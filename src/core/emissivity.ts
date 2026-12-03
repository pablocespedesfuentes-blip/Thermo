/** Emisividad referencial de un material. Los valores reales dependen del estado de la superficie. */
export interface Material {
  name: string;
  /** Valor sugerido. */
  emissivity: number;
  /** Rango habitual en la literatura, como texto. */
  range: string;
  group: 'Eléctrico' | 'Metales' | 'Construcción' | 'Otros';
}

/**
 * Tabla referencial para onda larga (8–14 µm). Son valores de orientación: la emisividad cambia con la
 * oxidación, la suciedad, el ángulo y la temperatura. Las cámaras DJI aceptan entre 0,10 y 1,00.
 */
export const MATERIALS: Material[] = [
  { name: 'Conductor de aluminio envejecido (ACSR/AAAC)', emissivity: 0.7, range: '0,50 – 0,90', group: 'Eléctrico' },
  { name: 'Conductor de aluminio nuevo, brillante', emissivity: 0.25, range: '0,20 – 0,30', group: 'Eléctrico' },
  { name: 'Conector o grampa de aluminio oxidado', emissivity: 0.6, range: '0,30 – 0,80', group: 'Eléctrico' },
  { name: 'Cobre oxidado', emissivity: 0.7, range: '0,60 – 0,80', group: 'Eléctrico' },
  { name: 'Cobre muy oxidado, negro', emissivity: 0.88, range: '0,85 – 0,90', group: 'Eléctrico' },
  { name: 'Porcelana vidriada (aisladores)', emissivity: 0.92, range: '0,90 – 0,94', group: 'Eléctrico' },
  { name: 'Vidrio (aisladores)', emissivity: 0.92, range: '0,85 – 0,95', group: 'Eléctrico' },
  { name: 'Goma de silicona (aisladores poliméricos)', emissivity: 0.9, range: '0,85 – 0,95', group: 'Eléctrico' },
  { name: 'Cinta aislante negra', emissivity: 0.95, range: '0,95 – 0,97', group: 'Eléctrico' },
  { name: 'PVC, aislación de cables', emissivity: 0.92, range: '0,90 – 0,95', group: 'Eléctrico' },
  { name: 'Acero galvanizado envejecido', emissivity: 0.65, range: '0,40 – 0,85', group: 'Metales' },
  { name: 'Acero galvanizado nuevo, brillante', emissivity: 0.25, range: '0,20 – 0,30', group: 'Metales' },
  { name: 'Acero oxidado', emissivity: 0.8, range: '0,70 – 0,90', group: 'Metales' },
  { name: 'Acero inoxidable sin pulir', emissivity: 0.45, range: '0,30 – 0,60', group: 'Metales' },
  { name: 'Hierro fundido oxidado', emissivity: 0.8, range: '0,65 – 0,95', group: 'Metales' },
  { name: 'Aluminio anodizado', emissivity: 0.8, range: '0,70 – 0,90', group: 'Metales' },
  { name: 'Superficie pintada (cualquier color, no metálica)', emissivity: 0.93, range: '0,90 – 0,96', group: 'Metales' },
  { name: 'Hormigón', emissivity: 0.93, range: '0,90 – 0,95', group: 'Construcción' },
  { name: 'Ladrillo', emissivity: 0.9, range: '0,85 – 0,95', group: 'Construcción' },
  { name: 'Madera', emissivity: 0.9, range: '0,85 – 0,95', group: 'Construcción' },
  { name: 'Asfalto', emissivity: 0.95, range: '0,93 – 0,97', group: 'Construcción' },
  { name: 'Goma, caucho (correas, revestimientos)', emissivity: 0.95, range: '0,93 – 0,97', group: 'Otros' },
  { name: 'Agua', emissivity: 0.96, range: '0,95 – 0,98', group: 'Otros' },
  { name: 'Suelo, tierra', emissivity: 0.93, range: '0,90 – 0,98', group: 'Otros' },
  { name: 'Vegetación', emissivity: 0.96, range: '0,94 – 0,98', group: 'Otros' },
  { name: 'Piel humana', emissivity: 0.98, range: '0,97 – 0,98', group: 'Otros' },
];
