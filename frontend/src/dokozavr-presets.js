import { el } from "./dokozavr-dom.js";

export const stamp = () => new Date().toISOString();
export const uid = () => crypto.randomUUID();

const baseline=[
['all','Проверить всё','#A4A7B2','Собери результаты пяти стандартных проверок по категориям.','Единый отчёт с отдельным разделом каждой проверки.'],
['spell','Орфография и пунктуация','#8295AC','Проверь орфографию, пунктуацию, грамматику, опечатки, повторы слов, согласование и речевые конструкции.','Для каждого замечания укажи цитату, исправление и объяснение.'],
['logic','Логика и структура','#968BAA','Проверь последовательность изложения, связность, противоречия, повторы положений, структуру, неоднозначности и соответствие выводов содержанию.','Список замечаний с цитатой, обоснованием и предложением.'],
['links','Реквизиты и ссылки','#7E9E9B','Проверь номера, даты, наименования организаций, реквизиты актов, ссылки на статьи, части и пункты. Проверь внутренние ссылки и пропуски. При отсутствии источника укажи, что достоверность реквизита не подтверждена.','Таблица реквизитов с источником и статусом подтверждения.'],
['shield','Антикоррупционная проверка','#AD987D','Выяви неопределённые формулировки, чрезмерную свободу усмотрения, необоснованные исключения, непрозрачные процедуры, избыточные требования и возможности злоупотребления полномочиями.','Предварительный аналитический вывод с цитатами и ограничениями.'],
['law','Конституционная проверка','#A38691','Проверь возможные противоречия конституционным принципам, правам и свободам человека в заданной юрисдикции по указанным источникам. Если юрисдикция или источники не заданы, запроси уточнение.','Предварительный аналитический вывод с источниками, цитатами и ограничениями.']
].map(([id,name,color,prompt,outputFormat])=>({id,name,color,prompt,outputFormat,icon:id,description:'',isBuiltIn:true,createdAt:stamp(),updatedAt:stamp(),jurisdiction:'',sources:''}));
const fields=Object.keys(baseline[0]);
export const modelKey='dinocube.scenarios.v1';
export const hex=v=>/^#[0-9a-f]{6}$/i.test(v);
export const defaults=id=>baseline.find(s=>s.id===id);
export function validate(data){
 if(data?.schemaVersion!==1||!Array.isArray(data.scenarios)||!data.scenarios.length||data.scenarios.length>1000)throw Error('Проверьте версию формата и список сценариев.');
 const seen=new Set();
 return data.scenarios.map(s=>{
 if(!s||typeof s!=='object'||fields.filter(k=>!['isBuiltIn','jurisdiction','sources'].includes(k)).some(k=>typeof s[k]!=='string')||!s.name.trim()||!s.prompt.trim()||!s.id.trim()||!hex(s.color)||typeof s.isBuiltIn!=='boolean'||[s.createdAt,s.updatedAt].some(v=>!Number.isFinite(Date.parse(v)))||['jurisdiction','sources'].some(k=>s[k]!=null&&typeof s[k]!=='string'))throw Error('Некорректные поля сценария. Проверьте название, инструкцию, цвет и даты.');
 if(seen.has(s.id))throw Error('В файле повторяется идентификатор сценария.');seen.add(s.id);
 return Object.fromEntries(fields.map(k=>[k,s[k]??'']));
 });
}
export function packet(list){return {schemaVersion:1,scenarios:list.map(s=>Object.fromEntries(fields.map(k=>[k,s[k]])))}}

export function readScenarioPresets() {
  let scenarios=baseline.map(s=>({...s})),startupIssue='';
  try{const raw=localStorage.getItem(modelKey);if(raw){const saved=validate(JSON.parse(raw));scenarios=[...baseline.map(b=>({...saved.find(s=>s.id===b.id)||b,isBuiltIn:true})),...saved.filter(s=>!defaults(s.id)).map(s=>({...s,isBuiltIn:false}))]}}catch{startupIssue='Не удалось прочитать сохранённые сценарии.'}
  return { scenarios, startupIssue };
}

export function copyOf(s){return {...s,id:uid(),name:s.name+' (копия)',isBuiltIn:false,createdAt:stamp(),updatedAt:stamp()}}
export function download(list){const url=URL.createObjectURL(new Blob([JSON.stringify(packet(list),null,2)],{type:'application/json'}));const a=el('a');a.href=url;a.download='докозавр-сценарии.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000)}
