export function plainSummary(text:string):string{
 return text.trim().replace(/\*\*|__|`/g,'');
}
