// Where the demo workspace, browser profiles and frames live (outside the repo).
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..', '..');
const WORK = process.env.DEMO_WORK || path.join(os.tmpdir(), 'collab-comments-demo');
const WS = path.join(WORK, 'bed-forecast');

module.exports = { REPO, WORK, WS };
