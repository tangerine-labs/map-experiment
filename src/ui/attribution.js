// Credits for the data on screen. The licences require them to be shown.

const LICENCES = {
  'CC BY 4.0': 'https://creativecommons.org/licenses/by/4.0/',
  'CC0 1.0': 'https://creativecommons.org/publicdomain/zero/1.0/',
  ODbL: 'https://www.openstreetmap.org/copyright',
};

/**
 * What the viewer always draws, each with the credit its licence asks for. The
 * overlays that are switched on add theirs (data/overlays.js).
 */
export const SOURCES = [
  // One line for everything measured from the height model, so that its owner is named once.
  { text: 'Building heights, tree heights and crowns, and terrain from Danmarks Højdemodel, © Danmarks Meteorologiske Institut, Kort og Grunddata', licence: 'CC BY 4.0' },
  { text: 'Trees from the tree register of Københavns Kommune', licence: 'CC BY 4.0' },
  { text: 'Building data from Bygnings- og Boligregistret (BBR)', licence: 'CC BY 4.0' },
  { text: 'Ground map and footprints © OpenStreetMap contributors', licence: 'ODbL' },
  { text: '3D city model, preservation values and green roofs © Københavns Kommune', licence: 'CC BY 4.0' },
  { text: 'Road noise from Københavns Kommune', licence: 'CC0 1.0' },
];

/** What the night adds: the lamps whose light is drawn. */
export const NIGHT_SOURCE = { text: 'Street lamps from Københavns Kommune', licence: 'CC0 1.0' };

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
