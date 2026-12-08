import {money} from '../market/contract.js';

export function element(tag,text='',attrs={}) {
  const item = document.createElement(tag);
  item.textContent = text;
  for (const [name,value] of Object.entries(attrs)) item.setAttribute(name,value);
  return item;
}

export function action(text,handler,attrs={}) {
  const button = element('button',text,{type:'button',...attrs});
  button.addEventListener('click',handler);
  return button;
}

/** 箱规编辑/结果时间点：既写 Performance 标记，也追加供验收脚本配对的样本。 */
export function recordCaseEdit() {
  try { performance.mark('case-edit-start'); } catch { /* 忽略标记限制 */ }
  try {
    const log = globalThis.caseTimings ?? (globalThis.caseTimings = []);
    log.push({kind:'edit',t:performance.now()});
  } catch { /* 量测不可用不影响业务 */ }
}

export function recordCaseResult() {
  try { performance.mark('case-result'); } catch { /* 忽略标记限制 */ }
  try {
    const log = globalThis.caseTimings ?? (globalThis.caseTimings = []);
    log.push({kind:'result',t:performance.now()});
  } catch { /* 量测不可用不影响业务 */ }
}

export function labelled(label,input) {
  const wrap = element('label',label);
  wrap.append(input);
  return wrap;
}

export async function request(path, {data,signal} = {}) {
  const response = await fetch(path,{
    signal,
    ...(data ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)} : {}),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.message),result,{status:response.status});
  return result;
}

export function table(headings,rows) {
  const output = element('table');
  const head = element('thead');
  const fields = element('tr');
  for (const title of headings) fields.append(element('th',title,{scope:'col'}));
  head.append(fields);
  const body = element('tbody');
  for (const row of rows) {
    const record = element('tr');
    for (const value of row) record.append(value instanceof HTMLElement ? value : element('td',String(value)));
    body.append(record);
  }
  output.append(head,body);
  return output;
}

export function totals(goods,freight,total) {
  const detail = element('dl','',{class:'totals'});
  for (const [title,value] of [['商品小计',goods],['发运费用',freight],['合计',total]]) {
    detail.append(element('dt',title),element('dd',money(value)));
  }
  return detail;
}
