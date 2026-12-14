const fs=require('fs');
const { buildDesignDoc } = require('./src/export');
const { NILE_DESIGN } = require('./src/design-template');
const names=['اختبار Instinct','مدرسة النيل الخاصة','Al-Nile Private School','Instinct International School','أ. محمد عبد الله Instinct'];
const questions=[{id:1,type_name:'علل',text:'سؤال تجريبي قصير.',type:'text'}];
const request={title:'اختبار الأسماء',subtitle:'',total_marks:10};
(async()=>{
  for(let i=0;i<names.length;i++){
    const brand={name:names[i],tagline:'اختبار',subject:'اختبار',color:'#0B5D57',lang:'ar',marks:'١٠',phone:'',design:NILE_DESIGN};
    fs.writeFileSync(`/tmp/nd${i}.docx`, await buildDesignDoc({request,brand,questions,withAnswers:false}));
  }
  console.log('ok');
})().catch(e=>{console.error(e);process.exit(1);});
