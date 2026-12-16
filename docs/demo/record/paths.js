// Where the demo workspace, browser profiles and frames live (outside the repo).
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..', '..');
const WORK = process.env.DEMO_WORK || path.join(os.tmpdir(), 'collab-comments-demo');
// The workspace path has symlinks resolved (macOS's /var is /private/var):
// Quarto mis-builds the output path when the source is reached through one.
// Profiles stay under WORK as given, since VS Code's IPC socket path must be short.
fs.mkdirSync(WORK, { recursive: true });
const WS = path.join(fs.realpathSync(WORK), 'bed-forecast');

module.exports = { REPO, WORK, WS };
