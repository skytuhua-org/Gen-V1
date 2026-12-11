import {createHash} from 'node:crypto';
import {createReadStream,readFileSync} from 'node:fs';

export const sha256Json=(value:unknown)=>sha256Hex(JSON.stringify(value));

export function sha256Hex(value:string|Uint8Array){
 return createHash('sha256').update(value).digest('hex');
}

export async function sha256File(path:string){
 const hash=createHash('sha256');
 for await(const chunk of createReadStream(path))hash.update(chunk);
 return hash.digest('hex');
}

export function sha256FileSync(path:string){
 return sha256Hex(readFileSync(path));
}
