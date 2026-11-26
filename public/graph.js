export function layoutGraph(variants, options = {}) {
  const { orientation = 'horizontal', padding = 24 } = options;
  const vertical = orientation === 'vertical';
  const { cardWidth = vertical ? 224 : 185, cardHeight = vertical ? 128 : 124,
    columnGap = vertical ? 248 : 212, rowGap = vertical ? 196 : 160 } = options;
  const leafGap = vertical ? Math.max(columnGap, cardWidth) : rowGap;
  const levelGap = vertical ? Math.max(rowGap, cardHeight) : columnGap;
  const byId = new Map(variants.map(v => [v.id, v]));
  const children = new Map(variants.map(v => [v.id, []]));
  const roots = [];
  for (const v of variants) {
    if (byId.has(v.parentId)) children.get(v.parentId).push(v);
    else roots.push(v);
  }
  const positions = new Map();
  let row = 0;
  const visit = (v, depth, ancestry = new Set()) => {
    if (ancestry.has(v.id) || positions.has(v.id)) return row++;
    const next = new Set(ancestry).add(v.id);
    const kids = children.get(v.id) || [];
    let slot;
    if (!kids.length) slot = row++;
    else {
      const childRows = kids.map(child => visit(child, depth + 1, next));
      slot = (childRows[0] + childRows.at(-1)) / 2;
    }
    const level = padding + depth * levelGap, cross = padding + slot * leafGap;
    positions.set(v.id, vertical ? { x: cross, y: level } : { x: level, y: cross });
    return slot;
  };
  roots.forEach(root => visit(root, 0));
  variants.forEach(v => { if (!positions.has(v.id)) visit(v, 0); });
  const maxX = Math.max(0, ...[...positions.values()].map(pos => pos.x));
  const maxY = Math.max(0, ...[...positions.values()].map(pos => pos.y));
  return { positions, width: maxX + cardWidth + padding, height: Math.max(330, maxY + cardHeight + padding) };
}

export function zoomAt(camera, factor, point, limits = [0.1, 2.5]) {
  const scale = Math.min(limits[1], Math.max(limits[0], camera.scale * factor));
  const worldX = (point.x - camera.x) / camera.scale;
  const worldY = (point.y - camera.y) / camera.scale;
  return { scale, x: point.x - worldX * scale, y: point.y - worldY * scale };
}

const cameras = new Map();
const keyFor = viewport => JSON.stringify([viewport.dataset.project, viewport.dataset.view, viewport.dataset.orientation]);
export function attachGraph(viewport) {
  const canvas = viewport.querySelector('.graph-canvas');
  const controls = viewport.closest('.graph-shell')?.querySelector('.graph-toolbar');
  const key = keyFor(viewport);
  const initial = !cameras.has(key);
  const camera = cameras.get(key) || { scale: viewport.dataset.view === 'full' ? 0.9 : 0.82, x: 0, y: 0 };
  cameras.set(key, camera);
  let drag = null, dragged = false;
  const apply = () => {
    canvas.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})`;
    const label = controls?.querySelector('[data-zoom-level]');
    if (label) label.textContent = `${Math.round(camera.scale * 100)}%`;
  };
  const point = event => {
    const rect = viewport.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const fit = () => {
    const scale = Math.min((viewport.clientWidth - 40) / canvas.offsetWidth, (viewport.clientHeight - 40) / canvas.offsetHeight, 1.2);
    camera.scale = Math.max(0.1, scale);
    camera.x = (viewport.clientWidth - canvas.offsetWidth * camera.scale) / 2;
    camera.y = (viewport.clientHeight - canvas.offsetHeight * camera.scale) / 2;
    apply();
  };
  const center = (initialPlacement = false) => {
    const width = viewport.clientWidth, height = viewport.clientHeight;
    const preview = initialPlacement && viewport.dataset.view !== 'full';
    if (preview && viewport.dataset.orientation === 'vertical') {
      camera.scale = Math.max(.6, Math.min(1, (width - 24) / canvas.offsetWidth, (height - 24) / canvas.offsetHeight));
      camera.x = (width - canvas.offsetWidth * camera.scale) / 2;
      camera.y = 12;
      apply();
      return;
    }
    const id = viewport.closest('.map-page')?.querySelector('[data-locate]')?.value || viewport.dataset.baseline;
    const node = canvas.querySelector(`[data-node-id="${CSS.escape(id)}"]`);
    if (!node) return;
    camera.scale = preview ? Math.min(1, Math.max(.56, (width - 24) / 625)) : 1;
    camera.x = preview ? 12 - node.offsetLeft * camera.scale : width / 2 - node.offsetLeft - node.offsetWidth / 2;
    camera.y = height / 2 - (node.offsetTop + node.offsetHeight / 2) * camera.scale;
    apply();
  };
  const pointerdown = event => {
    const interactive = event.target.closest('button, [data-action]');
    if (event.button !== 2 && (event.button !== 0 || interactive)) return;
    event.preventDefault();
    dragged = false;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, cameraX: camera.x, cameraY: camera.y };
    viewport.setPointerCapture(event.pointerId);
  };
  const pointermove = event => {
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) dragged = true;
    camera.x = drag.cameraX + dx; camera.y = drag.cameraY + dy; apply();
  };
  const pointerup = event => {
    if (!drag || drag.id !== event.pointerId) return;
    drag = null;
    if (dragged && event.button === 0) {
      viewport.dataset.dragged = 'true';
      setTimeout(() => { delete viewport.dataset.dragged; }, 0);
    }
  };
  const wheel = event => {
    event.preventDefault();
    const multiplier = Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.025 : 0.0015));
    Object.assign(camera, zoomAt(camera, multiplier, point(event)));
    apply();
  };
  const contextmenu = event => { if (!event.target.closest('.graph-toolbar')) event.preventDefault(); };
  const click = event => {
    if (viewport.dataset.dragged === 'true') { event.stopPropagation(); viewport.dataset.dragged = ''; }
  };
  const control = event => {
    const button = event.target.closest('[data-graph-control]');
    if (!button) return;
    if (button.dataset.graphControl === 'in' || button.dataset.graphControl === 'out') {
      const rect = viewport.getBoundingClientRect();
      Object.assign(camera, zoomAt(camera, button.dataset.graphControl === 'in' ? 1.2 : 1 / 1.2, { x: rect.width / 2, y: rect.height / 2 })); apply();
    } else if (button.dataset.graphControl === 'fit') fit();
    else if (button.dataset.graphControl === 'reset') { camera.scale = 1; camera.x = 20; camera.y = 20; apply(); }
    else if (button.dataset.graphControl === 'center') center();
  };
  const focus = event => {
    viewport.scrollLeft = 0;
    viewport.scrollTop = 0;
    const item = event.target.getBoundingClientRect(), area = viewport.getBoundingClientRect();
    const padding = 8;
    const shift = (start, end, min, max) => start < min ? min - start : end > max ? max - end : 0;
    camera.x += shift(item.left, item.right, area.left + padding, area.right - padding);
    camera.y += shift(item.top, item.bottom, area.top + padding, area.bottom - padding);
    apply();
  };
  viewport.addEventListener('focusin', focus);
  viewport.addEventListener('pointerdown', pointerdown);
  viewport.addEventListener('pointermove', pointermove);
  viewport.addEventListener('pointerup', pointerup);
  viewport.addEventListener('pointercancel', pointerup);
  viewport.addEventListener('wheel', wheel, { passive: false });
  viewport.addEventListener('contextmenu', contextmenu);
  viewport.addEventListener('click', click, true);
  controls?.addEventListener('click', control);
  apply();
  if (initial) requestAnimationFrame(() => { if (viewport.isConnected) center(true); });
  return () => {
    viewport.removeEventListener('focusin', focus);
    viewport.removeEventListener('pointerdown', pointerdown); viewport.removeEventListener('pointermove', pointermove);
    viewport.removeEventListener('pointerup', pointerup); viewport.removeEventListener('pointercancel', pointerup);
    viewport.removeEventListener('wheel', wheel); viewport.removeEventListener('contextmenu', contextmenu);
    viewport.removeEventListener('click', click, true); controls?.removeEventListener('click', control);
  };
}
