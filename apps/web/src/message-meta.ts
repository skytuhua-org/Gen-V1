const MONTHS=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
/** Relative age under 24h, absolute local time past it; '' on unparseable input. */
export function formatMessageTime(iso:string,now:number):string{
 const t=Date.parse(iso);if(!Number.isFinite(t))return '';
 const age=now-t;
 if(age<60000)return 'now';
 if(age<3600000)return Math.floor(age/60000)+'m ago';
 if(age<86400000)return Math.floor(age/3600000)+'h ago';
 return formatAbsoluteTime(iso);
}
export function formatAbsoluteTime(iso:string):string{
 const d=new Date(Date.parse(iso));if(!Number.isFinite(d.getTime()))return '';
 const p=(n:number)=>String(n).padStart(2,'0');
 return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${p(d.getHours())}:${p(d.getMinutes())}`;
}
export const messageRoleLabel=(role:string,fallback='Tool')=>role==='user'?'You':role==='assistant'?'Assistant':fallback;
