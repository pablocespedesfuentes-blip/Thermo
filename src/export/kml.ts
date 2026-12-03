/** Punto para Google Earth: dónde se tomó una imagen y qué se encontró. */
export interface Placemark {
  name: string;
  latitude: number;
  longitude: number;
  altitude?: number;
  description?: string;
}

function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Documento KML con un marcador por imagen. */
export function buildKml(title: string, placemarks: Placemark[]): string {
  const marks = placemarks
    .map(
      (p) =>
        `    <Placemark>\n      <name>${esc(p.name)}</name>\n` +
        (p.description ? `      <description>${esc(p.description)}</description>\n` : '') +
        `      <Point><coordinates>${p.longitude},${p.latitude},${p.altitude ?? 0}</coordinates></Point>\n    </Placemark>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n  <Document>\n    <name>${esc(title)}</name>\n${marks}\n  </Document>\n</kml>\n`;
}
