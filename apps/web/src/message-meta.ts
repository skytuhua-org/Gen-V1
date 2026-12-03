import {formatLocalClock,formatLocalDateTime,type TimeFormat} from './time-format';

const valid=(iso:string)=>Number.isFinite(new Date(iso).getTime());
/** Minute-precision local clock for a message send time; '' on unparseable input. */
export function formatMessageTime(iso:string,timeFormat:TimeFormat,locale?:string):string{
 return valid(iso)?formatLocalClock(iso,timeFormat,locale):'';
}
/** Full local date+time for a message time tooltip/accessibility name; '' on unparseable input. */
export function formatMessageDateTime(iso:string,timeFormat:TimeFormat,locale?:string):string{
 return valid(iso)?formatLocalDateTime(iso,timeFormat,locale,{weekday:'long',year:'numeric',month:'long',day:'numeric',hour:'numeric',minute:'2-digit'}):'';
}
export const messageRoleLabel=(role:string,fallback='Tool')=>role==='user'?'You':role==='assistant'?'Assistant':fallback;
