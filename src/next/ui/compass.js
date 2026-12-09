// A compass needle that points to true north. Clicking it turns the view north.

/** `button` is the element to turn into the compass. */
export function connectCompass(button, state) {
  const needle = document.createElement('span');
  needle.className = 'needle';
  button.replaceChildren(needle);
  button.title = 'Turn north up';
  button.setAttribute('aria-label', button.title);

  let bearing = null;
  const show = ({ camera }) => {
    if (camera.bearing === bearing) return;
    bearing = camera.bearing;
    needle.style.transform = `rotate(${-bearing}deg)`;
  };
  state.subscribe(show);
  show(state.get());

  button.addEventListener('click', () => state.set({ camera: { ...state.get().camera, bearing: 0 } }));
}
