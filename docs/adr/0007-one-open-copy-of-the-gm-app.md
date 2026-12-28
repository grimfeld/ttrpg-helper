# Only one copy of the GM app works on a data folder at a time

The GM app locks a file, `gm-app.lock`, in its data folder when it starts, and holds the lock until it ends. A copy that can't get the lock opens no window: it shows a message saying the GM app is already open, then exits.

Each copy keeps the whole open Campaign in memory and writes whole documents (ADR-0005), so with two copies open, the last one to save erased what the other had done. The lock covers the whole data folder, so Campaigns, Media and Scenes alike.

The lock is the operating system's, taken with Rust's standard library. The system releases it when the app ends, even by a crash or a kill, so the file left on disk never shuts the GM out. We chose this over Tauri's single-instance plugin, which would add a dependency and identifies the app rather than the data folder, and over checking for outside changes before each save, which would leave the GM to sort out two diverging copies.

## Consequences

- The main window has `"create": false` in `tauri.conf.json` and is opened by the app's setup, after the lock is taken. A window Tauri opened by itself could write before the check.
- Other windows of the same copy, such as the Broadcast window, need no lock of their own.
- The second copy doesn't bring the first one's window to the front: that needs the two copies to talk to each other.
- If the data folder can't be locked at all (for example on a network drive without file locks), the app says why and doesn't open, rather than risk the Campaigns.
