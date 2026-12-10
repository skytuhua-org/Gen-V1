import {HarnessError} from '../contracts/index.ts';
import {WORKER_FRAME_MAX_BYTES,workerFrameV1Schema,type WorkerFrameV1} from '../contracts/plugin-worker.ts';

const utf8=new TextDecoder('utf-8',{fatal:true});

/* ------------------------------------------------------------------ */
/* WorkerFrameV1 codec: 4-byte unsigned little-endian byte-length       */
/* prefix followed by UTF-8 JSON. The announced length is rejected      */
/* before any payload allocation or parsing; invalid UTF-8, unknown     */
/* kinds, extra fields and oversize frames never reach dispatch.        */
/* ------------------------------------------------------------------ */

/** Serialize one WorkerFrameV1 to the wire format: a 4-byte unsigned
 * little-endian byte-length prefix followed by UTF-8 JSON. The frame must
 * satisfy `workerFrameV1Schema`; throws FRAME_TOO_LARGE when the encoded body
 * exceeds the 1 MiB bound. */
export function encodeWorkerFrame(frame:WorkerFrameV1):Buffer{
 const parsed=workerFrameV1Schema.parse(frame);
 const body=Buffer.from(JSON.stringify(parsed),'utf8');
 if(body.length>WORKER_FRAME_MAX_BYTES)throw new HarnessError('FRAME_TOO_LARGE','The worker frame exceeds the 1 MiB bound.');
 const out=Buffer.alloc(4+body.length);out.writeUInt32LE(body.length,0);body.copy(out,4);return out;
}

/** Incremental decoder for the same length-prefixed wire format. The
 * announced length is rejected before any payload allocation; invalid UTF-8,
 * unknown kinds, extra fields and oversize frames throw PROTOCOL_VIOLATION or
 * FRAME_TOO_LARGE and never reach dispatch. */
export class WorkerFrameDecoder{
 private buffered=Buffer.alloc(0);
 /** Feed raw bytes; returns every complete frame the chunk finished. */
 push(chunk:Uint8Array):WorkerFrameV1[]{
  this.buffered=this.buffered.length?Buffer.concat([this.buffered,Buffer.from(chunk)]):Buffer.from(chunk);
  const frames:WorkerFrameV1[]=[];
  for(;;){
   if(this.buffered.length<4)return frames;
   const length=this.buffered.readUInt32LE(0);
   if(length>WORKER_FRAME_MAX_BYTES)throw new HarnessError('FRAME_TOO_LARGE','The worker announced a frame over the 1 MiB bound.');
   if(this.buffered.length<4+length)return frames;
   const body=this.buffered.subarray(4,4+length);this.buffered=this.buffered.subarray(4+length);
   let text:string;try{text=utf8.decode(body);}catch{throw new HarnessError('PROTOCOL_VIOLATION','The worker frame is not valid UTF-8.');}
   let value:unknown;try{value=JSON.parse(text);}catch{throw new HarnessError('PROTOCOL_VIOLATION','The worker frame is not valid JSON.');}
   const parsed=workerFrameV1Schema.safeParse(value);
   if(!parsed.success)throw new HarnessError('PROTOCOL_VIOLATION','The worker frame is malformed.');
   frames.push(parsed.data);
  }
 }
}
