import type {FastifyReply} from 'fastify';
import {isApiErrorCode,statusForError,type ApiErrorCode,type ErrorBody} from '../../packages/contracts/errors.ts';

// Single writer for the JSON error envelope so every route emits
// {error:{code,message,details?}} with a status derived from the code.
// Callers pass an explicit status only where the wire status predates
// the taxonomy map and must be preserved.
export function sendError(reply:FastifyReply,code:ApiErrorCode,message:string,options?:{status?:number;details?:unknown}) {
  const known = isApiErrorCode(code);
  const error: ErrorBody['error'] = known && code !== 'HOST_ERROR'
    ? {code, message, ...(options?.details !== undefined ? {details: options.details} : {})}
    : {code: 'HOST_ERROR', message: 'The host could not complete this request'};
  const status = known ? options?.status ?? statusForError(code) : 500;
  return reply.code(status).send({error} satisfies ErrorBody);
}
