const PDFDocument=require('pdfkit');const fs=require('fs');
const doc=new PDFDocument({size:[460,240]});
doc.pipe(fs.createWriteStream('/tmp/digits.pdf'));
const D='/tmp/warraq/public/assets/fonts/';
const fonts={Cairo:D+'Cairo-Bold.ttf',Plex:D+'IBMPlexSansArabic-Bold.ttf',Amiri:D+'Amiri-Bold.ttf',DejaVu:D+'DejaVuSans-Bold.ttf'};
const s='١ ٤ ٥ ٦ ٧';
let y=20;
for(const [name,file] of Object.entries(fonts)){
  try{ doc.registerFont(name,file); doc.font(name).fontSize(26).fillColor('#000').text(name+':  '+s,20,y); }catch(e){ doc.fontSize(14).text(name+' ERR '+e.message,20,y); }
  y+=52;
}
doc.end();
