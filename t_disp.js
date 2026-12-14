const { buildExamDocx } = require('./src/export');
const { normalizeDesign } = require('./src/design-template');
const { readZip, get } = require('./src/zipmini');
(async()=>{
  const saved = { id:'custom', name:'قالبي', colors:{primary:'#0C5C54', gold:'#E4A424', accent:'#0C5C54', ink:'#12242E', band:'#F4F8F8', border:'#CFD8DD', muted:'#7A8B96', sections:['#0C5C54']},
    header:{heightMm:38.1, stripeMm:2.7, badgeMm:21.3, badgeText:'م', badgeColor:'#E4A424'}, options:{columns:2}, answers:{lines:3} };
  const brand={name:'مدرسة النيل',tagline:'قسم',subject:'الدراسات',color:'#1a73a7',lang:'ar',marks:'٤٠',design:normalizeDesign(saved)};
  const q=[{id:1,type_name:'أكمل',text:'سؤال',type:'text'}];
  const b=await buildExamDocx({request:{title:'امتحان',total_marks:10},brand,questions:q,withAnswers:false,template:'branded'});
  const xml=get(readZip(b),'word/document.xml').toString('utf8');
  console.log('design id', brand.design.id);
  console.log('has 6B2D8E', xml.includes('6B2D8E'), '| has 0C5C54', xml.includes('0C5C54'), '| has E4A424', xml.includes('E4A424'), '| has C8102E', xml.includes('C8102E'));
})();
