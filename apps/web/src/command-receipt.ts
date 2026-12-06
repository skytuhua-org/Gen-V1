import {z} from 'zod';
import type {CommandReceipt} from '../../../packages/contracts/index.ts';
import {read} from './api.ts';

const commandReceiptResponseSchema=z.strictObject({
 commandId:z.string().min(1).max(1000),
 eventSeq:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
 result:z.unknown(),
 expired:z.literal(true).optional(),
}).refine(value=>'result' in value&&(value.expired!==true||value.result===null));

/** Validate the host receipt envelope and its command identity before interpreting a mutable result. */
export async function readCommandReceipt(response:Response,commandId:string,message:string):Promise<CommandReceipt>{
 const parsed=commandReceiptResponseSchema.safeParse(await read<unknown>(response));
 if(!parsed.success||parsed.data.commandId!==commandId||parsed.data.expired===true)throw Error(message);
 return{commandId:parsed.data.commandId,eventSeq:parsed.data.eventSeq,result:parsed.data.result};
}
