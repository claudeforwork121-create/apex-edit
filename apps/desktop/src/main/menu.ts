import { app, Menu, type MenuItemConstructorOptions, shell } from "electron";

/**
 * Native menu. Items send command ids to the renderer, which owns all behaviour
 * (so keyboard shortcuts and menu items always do the same thing).
 * Accelerators here are display-only hints for most items; the renderer's
 * shortcut system handles the keys so they work inside panels too.
 */
export function buildMenu(send: (command: string) => void, isDev: boolean): Menu {
  const item = (label: string, command: string, accelerator?: string): MenuItemConstructorOptions => ({
    label,
    accelerator,
    registerAccelerator: false,
    click: () => send(command),
  });
  const sep: MenuItemConstructorOptions = { type: "separator" };

  const template: MenuItemConstructorOptions[] = [
    {
      label: "&File",
      submenu: [
        item("New Project", "file.new", "Ctrl+N"),
        item("Open Project…", "file.open", "Ctrl+O"),
        sep,
        item("Save", "file.save", "Ctrl+S"),
        item("Save As…", "file.saveAs", "Ctrl+Shift+S"),
        sep,
        item("Import Media…", "file.import", "Ctrl+I"),
        item("Import 3D Model…", "file.import3d", "Ctrl+Shift+I"),
        sep,
        item("Export…", "file.export", "Ctrl+M"),
        item("Export Current Frame…", "file.exportFrame", "Ctrl+Shift+E"),
        sep,
        item("Project Settings…", "file.projectSettings"),
        sep,
        { role: "quit", label: "Exit" },
      ],
    },
    {
      label: "&Edit",
      submenu: [
        item("Undo", "edit.undo", "Ctrl+Z"),
        item("Redo", "edit.redo", "Ctrl+Shift+Z"),
        sep,
        item("Cut", "edit.cut", "Ctrl+X"),
        item("Copy", "edit.copy", "Ctrl+C"),
        item("Paste", "edit.paste", "Ctrl+V"),
        item("Duplicate", "edit.duplicate", "Ctrl+D"),
        item("Delete", "edit.delete", "Delete"),
        item("Ripple Delete", "edit.rippleDelete", "Shift+Delete"),
        sep,
        item("Select All", "edit.selectAll", "Ctrl+A"),
        item("Deselect All", "edit.deselectAll", "Ctrl+Shift+A"),
        sep,
        item("Keyboard Shortcuts…", "edit.shortcuts", "Ctrl+Alt+K"),
        item("Preferences…", "edit.preferences", "Ctrl+,"),
      ],
    },
    {
      label: "&Clip",
      submenu: [
        item("Split at Playhead", "clip.split", "S"),
        item("Trim Start to Playhead", "clip.trimStart", "Q"),
        item("Trim End to Playhead", "clip.trimEnd", "W"),
        sep,
        item("Speed / Duration…", "clip.speed", "Ctrl+R"),
        item("Enable / Disable", "clip.toggleEnabled", "Shift+E"),
        item("Link / Unlink", "clip.toggleLink", "Ctrl+L"),
        sep,
        item("Nest Selection", "clip.nest", "Alt+N"),
        item("Create Multicam Clip", "clip.multicam", "Alt+M"),
        sep,
        item("Add Cross Dissolve", "clip.addTransition", "Ctrl+T"),
        item("Add Text", "clip.addText", "T"),
        item("Add Solid Color", "clip.addSolid"),
        item("Add Adjustment Layer", "clip.addAdjustment"),
      ],
    },
    {
      label: "&Sequence",
      submenu: [
        item("New Sequence…", "sequence.new"),
        item("Sequence Settings…", "sequence.settings"),
        item("Back to Parent Sequence", "sequence.parent", "Alt+Up"),
        sep,
        item("Add Video Track", "sequence.addVideoTrack"),
        item("Add Audio Track", "sequence.addAudioTrack"),
        sep,
        item("Add Marker", "sequence.addMarker", "M"),
        item("Mark In", "sequence.markIn", "I"),
        item("Mark Out", "sequence.markOut", "O"),
        item("Clear In/Out", "sequence.clearInOut", "Ctrl+Shift+X"),
        sep,
        item("Toggle Snapping", "sequence.toggleSnap", "N"),
      ],
    },
    {
      label: "&3D",
      submenu: [
        item("New 3D Scene", "scene.new"),
        item("Open Scene Editor", "scene.open", "Ctrl+3"),
        sep,
        item("Add Camera", "scene.addCamera"),
        item("Add Light", "scene.addLight"),
        item("Add Empty", "scene.addEmpty"),
        item("Add Mannequin", "scene.addMannequin"),
        sep,
        item("Toggle Auto-Key", "scene.toggleAutoKey", "Shift+K"),
      ],
    },
    {
      label: "&View",
      submenu: [
        item("Zoom In Timeline", "view.zoomIn", "="),
        item("Zoom Out Timeline", "view.zoomOut", "-"),
        item("Zoom to Fit", "view.zoomFit", "Shift+Z"),
        sep,
        item("Show Scopes", "view.scopes"),
        item("Playback Stats", "view.stats"),
        sep,
        {
          label: "Sections",
          submenu: [
            item("Media", "view.section.media"), item("Scopes", "view.section.scopes"), item("Program Monitor", "view.section.monitor"),
            item("Inspector", "view.section.inspector"), item("Timeline", "view.section.timeline"), item("3D Media", "view.section.sceneMedia"),
            item("3D View", "view.section.scene"), item("CAD", "view.section.cad"),
          ],
        },
        {
          label: "Layouts",
          submenu: [item("Edit", "view.layout.Edit"), item("Animate", "view.layout.Animate"), item("Physics", "view.layout.Physics"), sep, item("Save Layout…", "view.customize")],
        },
        item("Customize…", "view.customize"),
        sep,
        { role: "togglefullscreen" },
        ...(isDev ? [sep, { role: "reload" } as MenuItemConstructorOptions, { role: "toggleDevTools" } as MenuItemConstructorOptions] : []),
      ],
    },
    {
      label: "&Help",
      submenu: [
        item("Keyboard Shortcuts", "edit.shortcuts"),
        { label: "Open Logs Folder", click: () => void shell.openPath(app.getPath("logs")) },
        item("Report a 3D Problem", "help.report3d"),
        item("About Apex Edit", "help.about"),
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}
