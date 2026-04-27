import { Resvg } from '@resvg/resvg-js';
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="50"><rect width="200" height="50" fill="#0f172a"/><text x="10" y="30" font-family="Inter" font-size="20" fill="#22c55e">Hello</text></svg>';
const r = new Resvg(svg, { font: { fontFiles: ['./assets/fonts/Inter-Regular.ttf','./assets/fonts/Inter-Bold.ttf'], defaultFontFamily: 'Inter', loadSystemFonts: false } });
const png = r.render().asPng();
console.log('OK png bytes:', png.length);
