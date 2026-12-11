// Small builders of page elements, shared by the panels.

export const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/** A two-column table of [label, value] rows; rows that are not a pair are left out. */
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
