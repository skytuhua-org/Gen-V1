/** Returns the exact validated external URL string, or undefined when it is not safe to render as a link. */
export function safeExternalHttpsUrl(value:string|undefined|null):string|undefined{
 if(!value||value.length>4096||value!==value.trim()||/[\u0000-\u0020\u007f]/.test(value))return undefined;
 let parsed:URL;
 try{parsed=new URL(value);}catch{return undefined;}
 if(parsed.protocol.toLowerCase()!=='https:'||!parsed.hostname||parsed.username||parsed.password)return undefined;
 return value;
}

/** Human-facing label for an already validated HTTPS URL. */
export function safeExternalHttpsLinkLabel(value:string):'Open on GitHub'|'Open external details'{
 const hostname=new URL(value).hostname.toLowerCase();
 return hostname==='github.com'||hostname.endsWith('.github.com')?'Open on GitHub':'Open external details';
}
