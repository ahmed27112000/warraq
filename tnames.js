const fs=require('fs');
const { renderDesignPdf } = require('./src/pdfdesign');
const { NILE_DESIGN } = require('./src/design-template');
const names=[['اختبار Instinct','اختبار'],['Instinct International School','Social Studies Dept'],['مدرسة النيل الخاصة','قسم الدراسات الاجتماعية'],['Al-Nile Private School','قسم الدراسات']];
const questions=[{id:1,type_name:'علل',text:'اشرح أهمية نهر النيل في الحضارة المصرية القديمة.',type:'text'}];
(async()=>{
 for (let i=0;i<names.length;i++){
  const brand={name:names[i][0],tagline:names[i][1],subject:'Social Studies',color:'#0B5D57',lang:'ar',marks:'٤٠',design:NILE_DESIGN};
  fs.writeFileSync('/tmp/nm'+i+'.pdf', await renderDesignPdf({request:{title:'امتحان — Test',subtitle:''},brand,questions}));
 }
 console.log('done');
})().catch(e=>{console.error(e);process.exit(1);});
