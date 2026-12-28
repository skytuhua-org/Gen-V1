export const NOT_ANSWERING='Gen V1 is not answering. Try again.';

export function errorMessage(cause:unknown,fallback:string):string{
 if(!(cause instanceof Error))return fallback;
 // What browsers say when the connection itself fails.
 return cause instanceof TypeError&&/^(?:failed to fetch|load failed|networkerror.*)$/i.test(cause.message)?NOT_ANSWERING:cause.message;
}

export function clamp(value:number,minimum:number,maximum:number):number{
 return Math.min(maximum,Math.max(minimum,value));
}

export function messageOf(error: unknown): string {
 return errorMessage(error, 'The request could not be completed.');
}
