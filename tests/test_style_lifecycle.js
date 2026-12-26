const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const source = fs.readFileSync(
  path.join(root, "zotero-glass-plugin/chrome/content/zoteroGlass.js"),
  "utf8"
);

function createFixture(modern = false) {
  const context = vm.createContext({});
  vm.runInContext(source, context, { filename: "zoteroGlass.js" });
  const glass = context.ZoteroGlass;
  const logs = [];
  const decorations = [];
  let pluginObserver = null;

  const itemTreePrototype = {
    _renderCell(index, data, column, isFirstColumn) {
      if (modern) {
        return this.getRow(index).renderCell(index, data, column, isFirstColumn, this._renderCtx);
      }
      return { dataKey: column.dataKey };
    },
  };
  const itemTreeModule = { prototype: itemTreePrototype };
  const renderCalls = [];
  // In Zotero 10, the collection view inherits _renderCell from ItemTree,
  // and the base method delegates ordinary cells to the row subclass.
  const collectionViewPrototype = Object.create(itemTreePrototype);
  const view = Object.create(collectionViewPrototype);
  view._renderCtx = { id: "row-render-context" };
  view.getRow = index => ({
    renderCell(...args) {
      renderCalls.push(args);
      return { dataKey: args[2].dataKey, rowIndex: index };
    },
  });
  let invalidations = 0;
  const visibleCells = {
    "#zotero-items-tree .cell.zoterostyle-status": [{ id: "visible-status" }],
    "#zotero-items-tree .cell.zoterostyle-textTags": [{ id: "visible-text" }],
    "#zotero-items-tree .cell.zoterostyle-publicationTags": [{ id: "visible-publication" }],
  };
  const doc = {
    getElementById(id) {
      return id === "zotero-pane" || id === "zotero-items-tree" ? {} : null;
    },
    querySelectorAll(selector) {
      return visibleCells[selector] || [];
    },
  };
  const win = {
    document: doc,
    require(moduleID) {
      assert.equal(moduleID, "zotero/itemTree");
      return itemTreeModule;
    },
    ZoteroPane: {
      itemsView: Object.assign(view, {
        tree: {
          invalidate() {
            invalidations += 1;
          },
        },
      }),
    },
  };

  context.Services = {
    wm: {
      getEnumerator() {
        let consumed = false;
        return {
          hasMoreElements() {
            return !consumed;
          },
          getNext() {
            consumed = true;
            return win;
          },
        };
      },
    },
  };
  context.Zotero = {
    Plugins: {
      addObserver(observer) {
        pluginObserver = observer;
      },
      removeObserver(observer) {
        assert.equal(observer, pluginObserver);
        pluginObserver = null;
      },
    },
  };

  glass.log = message => logs.push(message);
  glass.decorateStyleTagCell = (kind, cell) => {
    decorations.push([kind, cell]);
    cell.decoratedByGlass = kind;
    return 1;
  };

  return {
    glass,
    logs,
    decorations,
    invalidations: () => invalidations,
    itemTreePrototype,
    collectionViewPrototype,
    view,
    win,
    renderCalls,
    pluginObserver: () => pluginObserver,
  };
}

{
  const fixture = createFixture();
  const originalRenderer = fixture.itemTreePrototype._renderCell;
  fixture.glass.startStyleTagIntegration();
  assert.notEqual(fixture.itemTreePrototype._renderCell, originalRenderer);
  assert.equal(fixture.invalidations(), 1);
  assert.match(fixture.logs.at(-1), /hooks=1 cells=3/);

  for (const [dataKey, kind] of [
    ["zoterostyle-status", "status"],
    ["zoterostyle-textTags", "textTags"],
    ["zoterostyle-publicationTags", "publicationTags"],
  ]) {
    const cell = fixture.itemTreePrototype._renderCell(0, "", { dataKey });
    assert.equal(cell.decoratedByGlass, kind);
  }
  const plain = fixture.itemTreePrototype._renderCell(0, "", { dataKey: "title" });
  assert.equal(plain.decoratedByGlass, undefined);

  const styleWrapper = function (...args) {
    return originalRenderer.apply(this, args);
  };
  fixture.itemTreePrototype._renderCell = styleWrapper;
  fixture.pluginObserver().startup({ id: "zoterostyle@polygon.org" });
  assert.notEqual(fixture.itemTreePrototype._renderCell, styleWrapper);

  const beforeStop = fixture.decorations.length;
  fixture.glass.stopStyleTagIntegration();
  assert.equal(fixture.itemTreePrototype._renderCell, styleWrapper);
  assert.equal(fixture.pluginObserver(), null);
  fixture.itemTreePrototype._renderCell(0, "", { dataKey: "zoterostyle-status" });
  assert.equal(fixture.decorations.length, beforeStop);
}

{
  const fixture = createFixture(true);
  const originalRenderer = fixture.itemTreePrototype._renderCell;
  fixture.glass.startStyleTagIntegration();
  const column = { dataKey: "zoterostyle-status", custom: true };
  const data = 'unread\n{"tag":"/unread","color":"#6fafdb"}';
  const cell = fixture.view._renderCell(2, data, column, false);
  assert.equal(cell.decoratedByGlass, "status");
  assert.deepEqual(fixture.renderCalls[0], [2, data, column, false, fixture.view._renderCtx]);
  assert.equal(Object.hasOwn(fixture.collectionViewPrototype, "_renderCell"), false);
  // A column outside Style remains untouched. Non-item library header/spacer
  // rows are reconciled by DOM selectors without being read as Zotero items.
  const plain = fixture.view._renderCell(0, "Library", { dataKey: "title" }, true);
  assert.equal(plain.decoratedByGlass, undefined);
  fixture.view.getRow = () => { throw new Error("Must not inspect header/spacer rows"); };
  assert.equal(fixture.glass.refreshStyleTagIntegration("multi-selection").cells, 3);
  assert.equal(fixture.invalidations(), 1);
  assert.equal(fixture.glass.removeStyleTagRenderHook(fixture.win), true);
  assert.equal(fixture.view._renderCell, originalRenderer);
  assert.equal(fixture.glass.styleRenderHooks.size, 0);
  fixture.glass.stopStyleTagIntegration();
}

{
  const fixture = createFixture(true);
  fixture.glass.startStyleTagIntegration();
  const glassWrapper = fixture.itemTreePrototype._renderCell;
  const laterWrapper = function (...args) { return glassWrapper.apply(this, args); };
  fixture.itemTreePrototype._renderCell = laterWrapper;
  fixture.glass.stopStyleTagIntegration();
  assert.equal(fixture.itemTreePrototype._renderCell, laterWrapper);
  const cell = fixture.view._renderCell(1, "", { dataKey: "zoterostyle-status" }, false);
  assert.equal(cell.decoratedByGlass, undefined);
}

{
  const fixture = createFixture();
  fixture.glass.styleTagBackgroundOpacity = 0.85;
  assert.equal(
    fixture.glass.styleTagPalette("rgba(111, 175, 219, 0.13)").background,
    "rgba(111, 175, 219, 0.85)"
  );
  assert.equal(
    fixture.glass.styleTagPalette(
      "rgb(111 175 219 / var(--zotero-glass-style-tag-opacity, 0.85))"
    ).background,
    "rgba(111, 175, 219, 0.85)"
  );
  assert.equal(
    fixture.glass.styleTagPalette("rgba(111, 175, 219, 0)").background,
    "rgba(111, 175, 219, 0.85)"
  );
  assert.equal(
    fixture.glass.styleTagPalette("#6fafdb").background,
    "rgba(111, 175, 219, 0.85)"
  );
}

function fakeStyle(backgroundColor = "") {
  return {
    backgroundColor,
    background: backgroundColor,
    values: {},
    setProperty(name, value) {
      this.values[name] = value;
      if (name === "background-color") this.backgroundColor = value;
      if (name === "background") this.background = value;
    },
  };
}

{
  const fixture = createFixture();
  const label = { style: fakeStyle("rgba(20, 30, 40, 0.2)") };
  const dot = { style: fakeStyle("rgb(255, 255, 255)"), matches: () => true };
  const inner = { style: fakeStyle() };
  const chip = {
    style: fakeStyle(),
    parentElement: null,
    querySelectorAll(selector) {
      if (selector === "span") return [label];
      if (selector === ".circle > div") return [dot];
      return [];
    },
  };
  const cell = {
    firstElementChild: chip,
    querySelector(selector) {
      return selector === ".inner" ? inner : null;
    },
  };
  chip.parentElement = cell;
  inner.parentElement = chip;
  label.parentElement = inner;

  fixture.glass.styleTagBackgroundOpacity = 0.85;
  assert.equal(
    fixture.glass.solidifyStyleStatusCell(
      cell,
      'unread\n{"tag":"/unread","color":"#6fafdb"}'
    ),
    true
  );
  assert.equal(chip.style.backgroundColor, "rgba(111, 175, 219, 0.85)");
  assert.equal(chip.style.values["border-radius"], undefined);
  assert.equal(chip.style.values.border, undefined);
  assert.equal(label.style.backgroundColor, "rgba(20, 30, 40, 0.2)");
  assert.equal(dot.style.backgroundColor, "#FFFFFF");
}

{
  const fixture = createFixture();
  const chip = {
    textContent: "Q1",
    style: fakeStyle("rgba(255, 226, 221, 0)"),
  };
  const cell = {
    querySelectorAll(selector) {
      return selector === "span" ? [chip] : [];
    },
  };
  fixture.glass.styleTagBackgroundOpacity = 0.85;
  assert.equal(fixture.glass.solidifyStyleTextTagCell(cell), 1);
  assert.equal(chip.style.backgroundColor, "rgba(255, 226, 221, 0.85)");
  assert.equal(chip.style.values.color, undefined);
  assert.equal(chip.style.values.opacity, undefined);
  fixture.glass.styleTagBackgroundOpacity = 0.42;
  assert.equal(fixture.glass.solidifyStyleTextTagCell(cell), 1);
  assert.equal(chip.style.backgroundColor, "rgba(255, 226, 221, 0.42)");
}

{
  const fixture = createFixture();
  const chip = {
    textContent: "ghgjh",
    style: fakeStyle("rgba(142, 68, 173, 0.13)"),
  };
  const cell = {
    querySelectorAll(selector) {
      return selector === "span" ? [chip] : [];
    },
  };
  fixture.glass.styleTagBackgroundOpacity = 0.68;
  assert.equal(fixture.glass.solidifyStyleTextTagCell(cell, true), 1);
  assert.equal(chip.style.backgroundColor, "rgba(142, 68, 173, 0.68)");
  assert.equal(chip.style.values.color, "#FFFFFF");
  assert.equal(chip.style.values.opacity, "1");
}

// Zotero 11: main window without #zotero-pane at onMainWindowLoad, multi-tab library views,
// secondary .zotero-items-tree cells, and per-window reader glass geometry.
{
  const context = vm.createContext({});
  vm.runInContext(source, context, { filename: "zoteroGlass.js" });
  const glass = context.ZoteroGlass;
  const bridge = context.NativeGlassBridge;
  const decorations = [];

  function makeElement(tag) {
    const attrs = new Map();
    return {
      tagName: tag,
      id: "",
      parentNode: null,
      children: [],
      removed: false,
      setAttribute(name, value) {
        attrs.set(name, String(value));
      },
      getAttribute(name) {
        return attrs.has(name) ? attrs.get(name) : null;
      },
      removeAttribute(name) {
        attrs.delete(name);
      },
      addEventListener() {},
      remove() {
        this.removed = true;
        if (this.parentNode) {
          this.parentNode.children = this.parentNode.children.filter(c => c !== this);
        }
      },
      insertBefore(node, ref) {
        node.parentNode = this;
        const idx = this.children.indexOf(ref);
        if (idx === -1) this.children.push(node);
        else this.children.splice(idx, 0, node);
      },
      appendChild(node) {
        node.parentNode = this;
        this.children.push(node);
      },
    };
  }

  function makeLibraryView(tabID, primary) {
    const toolbar = makeElement("hbox");
    toolbar.id = primary ? "zotero-items-toolbar" : `zotero-items-toolbar-${tabID}`;
    const search = makeElement("quick-search-textbox");
    search.id = primary ? "zotero-tb-search" : `zotero-tb-search-${tabID}`;
    toolbar.appendChild(search);
    const itemsTree = { id: primary ? "zotero-items-tree" : `zotero-items-tree-${tabID}` };
    const statusCell = { id: `status-${tabID}` };
    const textCell = { id: `text-${tabID}` };
    let invalidations = 0;

    return {
      tabID,
      toolbar,
      search,
      itemsView: {
        tree: {
          invalidate() {
            invalidations += 1;
          },
        },
      },
      invalidations: () => invalidations,
      getElement(baseID) {
        if (baseID === "zotero-items-toolbar") return toolbar;
        if (baseID === "zotero-tb-search") return search;
        if (baseID === "zotero-items-tree") return itemsTree;
        return null;
      },
      querySelector(selector) {
        if (selector === ".zotero-items-tree") return itemsTree;
        if (selector.includes("zotero-glass-toolbarbutton")) {
          return toolbar.children.find(c =>
            c.id === "zotero-glass-toolbarbutton" ||
            String(c.getAttribute("class") || "").includes("zotero-glass-toolbarbutton")
          ) || null;
        }
        return null;
      },
      querySelectorAll(selector) {
        if (selector === ".zotero-items-tree .cell.zoterostyle-status") return [statusCell];
        if (selector === ".zotero-items-tree .cell.zoterostyle-textTags") return [textCell];
        if (selector.includes("zotero-glass-toolbarbutton")) {
          return toolbar.children.filter(c =>
            c.id === "zotero-glass-toolbarbutton" ||
            String(c.getAttribute("class") || "").includes("zotero-glass-toolbarbutton")
          );
        }
        return [];
      },
    };
  }

  const itemTreeProto = {
    _renderCell(_index, _data, column) {
      return { dataKey: column.dataKey };
    },
  };
  const docEl = makeElement("window");
  const views = [];
  const doc = {
    title: "My Library - Zotero",
    documentElement: docEl,
    getElementById(id) {
      // Zotero 11 before tabs restore: NO #zotero-pane and NO #zotero-items-tree,
      // only #zotero-pane-stack / #tabs-deck / #zotero-title-bar.
      if (id === "zotero-pane-stack" || id === "tabs-deck" || id === "zotero-title-bar") {
        return {};
      }
      if (id === "zotero-glass-toolbarbutton") {
        for (const v of views) {
          const hit = v.toolbar.children.find(c => c.id === id);
          if (hit) return hit;
        }
      }
      return null;
    },
    querySelector(selector) {
      if (selector === ".zotero-items-tree" && views.length) return {};
      return null;
    },
    querySelectorAll(selector) {
      if (selector === "browser, iframe, frame") return [];
      const matches = [];
      for (const v of views) {
        matches.push(...v.querySelectorAll(selector));
      }
      return matches;
    },
    createXULElement: makeElement,
    createProcessingInstruction() {
      return makeElement("pi");
    },
    insertBefore() {},
  };
  const win = {
    document: doc,
    require(id) {
      assert.equal(id, "zotero/itemTree");
      return { prototype: itemTreeProto };
    },
    ZoteroPane: {
      get libraryViews() {
        return views;
      },
      itemsView: null,
    },
  };

  // Second main window displaying a PDF reader tab simultaneously.
  const readerDocEl = makeElement("window");
  const readerEl = {
    ownerDocument: null,
    getBoundingClientRect: () => ({ x: 0, y: 38, width: 1200, height: 762 }),
  };
  const readerDoc = {
    location: { href: "resource://zotero/reader/reader.html" },
    documentElement: readerEl,
    getElementById: id => (id === "reader-ui" ? readerEl : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    defaultView: null,
  };
  const readerWin2 = {
    innerWidth: 1200,
    innerHeight: 800,
    document: null,
  };
  const readerFrame = {
    hidden: false,
    ownerDocument: null,
    getAttribute: () => null,
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
    contentWindow: {
      frameElement: null,
      document: readerDoc,
    },
  };
  readerFrame.contentWindow.frameElement = readerFrame;
  readerDoc.defaultView = readerFrame.contentWindow;
  readerEl.ownerDocument = readerDoc;
  const win2Doc = {
    title: "Paper A - Zotero",
    documentElement: readerDocEl,
    defaultView: readerWin2,
    getElementById: id => (id === "zotero-title-bar" ? {} : null),
    querySelector: () => null,
    querySelectorAll: sel => (sel === "browser, iframe, frame" ? [readerFrame] : []),
  };
  readerFrame.ownerDocument = win2Doc;
  readerWin2.document = win2Doc;

  context.Services = {
    wm: {
      getEnumerator() {
        const list = [win, readerWin2];
        let i = 0;
        return {
          hasMoreElements: () => i < list.length,
          getNext: () => list[i++],
        };
      },
    },
  };
  glass.log = () => {};
  glass.readConfig = () => ({ ...glass.defaults });
  glass.applyConfig = () => ({ ok: true });
  glass.styleTagIntegrationActive = true;
  glass.decorateStyleTagCell = (kind, cell) => {
    decorations.push([kind, cell.id]);
    return 1;
  };

  // 1. onMainWindowLoad succeeds in Zotero 11 even before #zotero-pane exists
  glass.onMainWindowLoad(win);
  assert.equal(docEl.getAttribute("zotero-glass-active"), "true");
  assert.equal(glass.styleRenderHooks.size, 1);

  // 2. Primary and secondary library views load via onLibraryViewLoad
  const view1 = makeLibraryView("zotero-pane", true);
  const view2 = makeLibraryView("tab-k3Xq9TzA", false);
  views.push(view1, view2);
  glass.onLibraryViewLoad(win, view1);
  glass.onLibraryViewLoad(win, view2);

  assert.equal(view1.toolbar.children[0].id, "zotero-glass-toolbarbutton");
  assert.equal(view2.toolbar.children[0].id, "zotero-glass-toolbarbutton-tab-k3Xq9TzA");
  assert.equal(
    view2.toolbar.children[0].getAttribute("class"),
    "toolbarbutton-1 zotero-glass-toolbarbutton"
  );
  assert.deepEqual(decorations, [
    ["status", "status-zotero-pane"],
    ["textTags", "text-zotero-pane"],
    ["status", "status-tab-k3Xq9TzA"],
    ["textTags", "text-tab-k3Xq9TzA"],
  ]);

  // 3. Closing a library view removes its toolbar button without affecting other views
  glass.onLibraryViewUnload(win, view2);
  assert.equal(view2.toolbar.children.length, 1);
  assert.equal(view1.toolbar.children.length, 2);

  // 4. Multi-window reader geometry sets zotero-glass-reader-active ONLY on the reader window
  const geom = glass.readerGlassGeometry();
  assert.equal(docEl.getAttribute("zotero-glass-reader-active"), null);
  assert.equal(readerDocEl.getAttribute("zotero-glass-reader-active"), "true");
  assert.equal(geom.windows.length, 2);
  assert.equal(geom.windows[0].title, "My Library - Zotero");
  assert.equal(geom.windows[0].cutouts.length, 0);
  assert.equal(geom.windows[1].title, "Paper A - Zotero");
  assert.equal(geom.windows[1].cutouts.length, 1);
  assert.equal(geom.windows[1].cutouts[0].y, 38);

  // 5. NativeGlassBridge.isZoteroMainWindow recognizes Zotero 11 "<Tab> - Zotero" titles
  bridge.sel = name => name;
  bridge.nsString = value => String(value);
  bridge.isNil = v => !v;
  bridge.f = {
    msg_id: (obj, sel) => (sel === "title" ? obj.title : null),
    msg_bool_id: (str, sel, arg) => {
      if (sel === "isEqualToString:") return str === arg;
      if (sel === "hasSuffix:") return String(str).endsWith(arg);
      return false;
    },
  };
  assert.equal(bridge.isZoteroMainWindow({ title: "Zotero" }), true);
  assert.equal(bridge.isZoteroMainWindow({ title: "My Library - Zotero" }), true);
  assert.equal(bridge.isZoteroMainWindow({ title: "Paper A - Zotero" }), true);
  assert.equal(bridge.isZoteroMainWindow({ title: "Zotero Settings" }), false);

  // 6. Reader transparency, independent vs unified title bar & toolbar darkness
  const sanitized = glass.sanitizeConfig({
    backgroundTransparency: 0.15,
    reader: {
      backgroundTransparency: 0.25,
      unifyTitleBar: false,
      titleBarTransparency: 0.5,
      toolbarTransparency: 0.1,
      backgroundColor: "#101418",
    },
  });
  assert.equal(sanitized.backgroundTransparency, 0.15);
  assert.equal(sanitized.reader.backgroundTransparency, 0.25);
  assert.equal(sanitized.reader.unifyTitleBar, false);
  assert.equal(sanitized.reader.titleBarTransparency, 0.5);
  assert.equal(sanitized.reader.toolbarTransparency, 0.1);
  assert.equal(sanitized.reader.backgroundColor, "#101418");
  assert.equal(Number(glass.overlayAlphaForTransparency(0.1).toFixed(2)), 0.9);
  assert.equal(Number(glass.overlayAlphaForTransparency(0.95).toFixed(2)), 0.05);
  assert.equal(Number(glass.toolbarOverlayAlphaForTransparency(1).toFixed(2)), 0);
  const independentCSS = glass.readerSidebarGlassCSS(sanitized.sidebar, sanitized.reader);
  assert.match(independentCSS, /--zotero-glass-reader-titlebar-bg: rgba\(16, 20, 24, 0\.500\)/);
  assert.match(independentCSS, /--zotero-glass-reader-toolbar-bg: rgba\(16, 20, 24, 0\.900\)/);
  assert.match(independentCSS, /:root\[zotero-glass-reader-active="true"\] #zotero-title-bar/);
  assert.match(independentCSS, /#reader-ui > div > \.toolbar/);

  const unifiedCSS = glass.readerSidebarGlassCSS(sanitized.sidebar, {
    ...sanitized.reader,
    unifyTitleBar: true,
  });
  assert.match(unifiedCSS, /--zotero-glass-reader-titlebar-bg: rgba\(16, 20, 24, 0\.900\)/);
  assert.match(unifiedCSS, /--zotero-glass-reader-toolbar-bg: rgba\(16, 20, 24, 0\.900\)/);
}

console.log("Style tag render-hook lifecycle scenarios passed");
