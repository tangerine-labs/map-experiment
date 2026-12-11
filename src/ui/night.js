// The switch between day and night. Keeps `state.night`, keeps it in the page
// as the class "night" on the root element, for the stylesheet, and keeps it in the
// URL as "?night=1", in the query so that the hash stays the view and nothing
// else, as old links have it: a link with it opens at night.

const PARAMETER = 'night';

/** Whether a URL's query ("?night=1&...") asks for the night. */
export function nightFromSearch(search) {
  const value = new URLSearchParams(search).get(PARAMETER);
  return value !== null && value !== '0' && value !== 'false';
}

/** The query with the night switched on or off in it, and everything else kept: "" or "?...". */
export function searchWithNight(search, on) {
  const query = new URLSearchParams(search);
  if (on) query.set(PARAMETER, '1');
  else query.delete(PARAMETER);
  const text = query.toString();
  return text ? `?${text}` : '';
}

/** Fill `element` with the switch, kept in step with the state and the URL. */
export function connectNight(element, state) {
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.addEventListener('change', () => state.set({ night: box.checked }));
  const row = document.createElement('label');
  row.append(box, 'Night');
  element.append(row);

  let shown = null;
  const show = ({ night }) => {
    const on = Boolean(night);
    if (on === shown) return;
    shown = on;
    box.checked = on;
    document.documentElement.classList.toggle('night', on);
    const search = searchWithNight(location.search, on);
    if (search !== location.search) history.replaceState(history.state, '', `${location.pathname}${search}${location.hash}`);
  };
  state.subscribe(show);
  show(state.get());
}
