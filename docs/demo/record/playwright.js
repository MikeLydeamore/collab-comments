// Use a local Playwright if one is installed, otherwise the global one.
const { execSync } = require('child_process');
const path = require('path');

try {
  module.exports = require('playwright');
} catch {
  const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
  module.exports = require(path.join(root, 'playwright'));
}
