var chromeHandle;
var pluginScope;

function install(data, reason) {}

async function startup({ id, version, resourceURI, rootURI }, reason) {
  if (!rootURI) {
    rootURI = resourceURI.spec;
  }

  var aomStartup = Components.classes[
    "@mozilla.org/addons/addon-manager-startup;1"
  ].getService(Components.interfaces.amIAddonManagerStartup);
  var manifestURI = Services.io.newURI(rootURI + "manifest.json");
  chromeHandle = aomStartup.registerChrome(manifestURI, [
    ["content", "zotero-glass", rootURI + "chrome/content/"],
  ]);

  pluginScope = {
    rootURI,
    Zotero,
    Services,
    Components,
    ChromeUtils,
    Cc: Components.classes,
    Ci: Components.interfaces,
  };
  if (typeof Services.scriptloader.loadSubScriptWithOptions === "function") {
    Services.scriptloader.loadSubScriptWithOptions(
      rootURI + "chrome/content/zoteroGlass.js",
      {
        target: pluginScope,
        allowUnsafeURL: true,
      }
    );
  } else {
    Services.scriptloader.loadSubScript(rootURI + "chrome/content/zoteroGlass.js", pluginScope);
  }
  await pluginScope.ZoteroGlass.startup(rootURI);
}

async function onMainWindowLoad({ window }, reason) {
  pluginScope?.ZoteroGlass?.onMainWindowLoad(window);
}

async function onMainWindowUnload({ window }, reason) {
  pluginScope?.ZoteroGlass?.onMainWindowUnload(window);
}

async function onLibraryViewLoad({ window, libraryView }, reason) {
  pluginScope?.ZoteroGlass?.onLibraryViewLoad(window, libraryView);
}

async function onLibraryViewUnload({ window, libraryView }, reason) {
  pluginScope?.ZoteroGlass?.onLibraryViewUnload(window, libraryView);
}

async function shutdown({ id, version, resourceURI, rootURI }, reason) {
  if (reason === APP_SHUTDOWN) {
    return;
  }

  pluginScope?.ZoteroGlass?.shutdown();
  if (chromeHandle) {
    chromeHandle.destruct();
    chromeHandle = null;
  }
}

async function uninstall(data, reason) {}
