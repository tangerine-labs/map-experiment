// Tells a click on the canvas from a drag that moves the view.

const SLACK = 4; // pixels the pointer may wander between press and release

/** Calls `handler(x, y)`, in pixels from the canvas's corner, for a click of the main button. */
export function onClick(canvas, handler) {
  let pressed = null;
  canvas.addEventListener('pointerdown', (event) => {
    pressed = event.isPrimary && event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
  });
  canvas.addEventListener('pointerup', (event) => {
    if (!pressed || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > SLACK) return;
    pressed = null;
    const box = canvas.getBoundingClientRect();
    handler(event.clientX - box.left, event.clientY - box.top);
  });
  canvas.addEventListener('pointercancel', () => {
    pressed = null;
  });
}
