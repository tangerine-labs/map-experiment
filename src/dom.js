// Small DOM builders shared by the panel and the popups.

export const UNKNOWN_COLOUR = '#c4c4c4';

export const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

export function swatchRow(label, colour) {
  const row = element('div', 'key');
  const swatch = element('span', 'swatch');
  swatch.style.background = colour;
  row.append(swatch, label);
  return row;
}

// The legend for a colour mode or an overlay: a ramp with ticks, or a list of swatches.
export function legendNodes(spec) {
  const nodes = [];
  if (spec.stops) {
    const ramp = element('div', 'ramp');
    ramp.style.background = `linear-gradient(to right, ${spec.stops.map(([, colour]) => colour).join(', ')})`;
    const ticks = element('div', 'ticks');
    ticks.append(...spec.stops.map(([value], i) => element('span', '', spec.label(value, i === spec.stops.length - 1, i === 0))));
    nodes.push(ramp, ticks);
  }
  for (const [label, colour] of spec.categories ?? []) nodes.push(swatchRow(label, colour));
  if (spec.unknown) nodes.push(swatchRow(spec.unknown, UNKNOWN_COLOUR));
  return nodes;
}

export function table(rows) {
  const node = document.createElement('table');
  for (const [label, value] of rows.filter(Boolean)) {
    const tr = node.insertRow();
    tr.insertCell().textContent = label;
    tr.insertCell().textContent = value;
  }
  return node;
}

export function link(href, text) {
  const node = element('a', '', text);
  node.href = href;
  node.target = '_blank';
  node.rel = 'noopener';
  return node;
}
