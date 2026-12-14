const fs=require('fs');
const { buildDesignDoc } = require('./src/export');
const { renderDesignPdf } = require('./src/pdfdesign');
const { NILE_DESIGN } = require('./src/design-template');
const brand={name:'Instinct اختبار',tagline:'اختبار',subject:'اختبار',color:'#0B5D57',lang:'ar',marks:'٤٠',phone:'',design:NILE_DESIGN};
const questions=[
  {id:1,type_name:'علل',text:'تسمية عصر الدولة القديمة بعصر بناة الأهرام.',type:'text'},
  {id:2,type_name:'اختيار من متعدد',text:'أي القارات تُعد أكبر قارات العالم مساحة؟',type:'mcq',options:['أفريقيا','أستراليا','آسيا','أوروبا'],correct_index:2},
  {id:3,type_name:'اختيار من متعدد',text:'من الملك الذي عقد أقدم معاهدة سلام في التاريخ؟',type:'mcq',options:['تحتمس الثالث','رمسيس الثاني','أمنحتب الثالث','سنفرو'],correct_index:1},
  {id:4,type_name:'أكمل',text:'اتخذ الملك مينا مدينة .......... عاصمة لمصر الموحدة.',type:'text'},
  {id:5,type_name:'صح وخطأ',text:'أقام الملك سنورست الثالث سد الالهون بالفيوم.',type:'truefalse'},
];
const request={title:'اختبار تصميم مرجعي — تجريبي',subtitle:'',total_marks:40};
(async()=>{
  fs.writeFileSync('/tmp/l15.docx', await buildDesignDoc({request,brand,questions,withAnswers:false}));
  fs.writeFileSync('/tmp/l15.pdf', await renderDesignPdf({request,brand,questions}));
  console.log('ok');
})().catch(e=>{console.error(e);process.exit(1);});
