// Drag the sidebar sash to make the sidebar `width` CSS px wide.
module.exports = async function widenSidebar(page, width) {
  const info = await page.evaluate(() => {
    const sb = document.querySelector('.part.sidebar').getBoundingClientRect();
    const sashes = [...document.querySelectorAll('.monaco-sash.vertical')].map(s => s.getBoundingClientRect())
      .filter(r => r.height > 300).map(r => ({ x: r.left + r.width / 2, y: r.top + r.height / 2, d: Math.abs(r.left + r.width / 2 - sb.right) }));
    sashes.sort((a, b) => a.d - b.d);
    return { right: sb.right, left: sb.left, sash: sashes[0] };
  });
  const s = info.sash;
  await page.mouse.move(s.x, s.y); await page.waitForTimeout(200);
  await page.mouse.down(); await page.waitForTimeout(100);
  await page.mouse.move(s.x + 20, s.y, { steps: 5 });
  await page.mouse.move(info.left + width, s.y, { steps: 15 });
  await page.mouse.up(); await page.waitForTimeout(400);
};
