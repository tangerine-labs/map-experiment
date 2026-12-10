// Two buttons that move the camera in and out: each press halves or doubles
// its distance to the point looked at, which is one zoom level.

/** `element` is filled with the buttons. The camera keeps the distance within its limits. */
export function connectZoom(element, state) {
  const button = (text, title, factor) => {
    const node = document.createElement('button');
    node.type = 'button';
    node.textContent = text;
    node.title = title;
    node.setAttribute('aria-label', title);
    node.addEventListener('click', () => {
      const { camera } = state.get();
      state.set({ camera: { ...camera, distance: camera.distance * factor } });
    });
    return node;
  };
  element.replaceChildren(button('+', 'Zoom in', 0.5), button('−', 'Zoom out', 2));
}
