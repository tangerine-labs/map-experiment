// Credits for the data on screen. The licences require them to be shown.

const LICENCES = {
  'CC BY 4.0': 'https://creativecommons.org/licenses/by/4.0/',
};

/**
 * What the viewer draws so far, each with the credit its licence asks for. A
 * layer added to the scene gets its line here.
 */
export const SOURCES = [
  { text: 'Terrain from Danmarks Højdemodel, © Danmarks Meteorologiske Institut, Kort og Grunddata', licence: 'CC BY 4.0' },
  { text: 'Trees from the tree register of Københavns Kommune', licence: 'CC BY 4.0' },
  { text: 'Tree heights and crowns computed from Danmarks Højdemodel, Klimadatastyrelsen', licence: 'CC BY 4.0' },
];

/** Fill `element` with the credits for `sources`. */
export function showAttribution(element, sources = SOURCES) {
  element.replaceChildren(
    ...sources.flatMap(({ text, licence }, i) => {
      const link = document.createElement('a');
      link.href = LICENCES[licence];
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = licence;
      return [i ? '. ' : '', `${text}, `, link];
    }),
  );
}
