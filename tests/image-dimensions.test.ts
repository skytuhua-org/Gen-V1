import {expect,it} from 'vitest';
import {sniffImageDimensions} from '../packages/workspace/image-dimensions.ts';

// A valid minimal PNG signature+IHDR whose header declares the given size.
const png=(width:number,height:number,aclt=false)=>{
 const ihdr=Buffer.alloc(25);ihdr.writeUInt32BE(13,0);ihdr.write('IHDR',4,'ascii');ihdr.writeUInt32BE(width,8);ihdr.writeUInt32BE(height,12);
 const chunks=[Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),ihdr])];
 if(aclt){const ctl=Buffer.alloc(20);ctl.writeUInt32BE(8,0);ctl.write('acTL',4,'ascii');chunks.push(ctl);}
 return Buffer.concat(chunks);
};

it('reads PNG IHDR dimensions and detects animated PNGs',()=>{
 expect(sniffImageDimensions('.png',png(2,2))).toEqual({width:2,height:2,animated:false});
 expect(sniffImageDimensions('.png',png(20000,20000))).toEqual({width:20000,height:20000,animated:false});
 expect(sniffImageDimensions('.png',png(100,100,true))?.animated).toBe(true);
 expect(sniffImageDimensions('.png',png(100,100))?.animated).toBe(false);
});

it('reads GIF logical screen dimensions',()=>{
 const gif=Buffer.concat([Buffer.from('GIF89a','ascii'),Buffer.from([5,0,7,0,0,0,0,0x3b])]);
 expect(sniffImageDimensions('.gif',gif)).toMatchObject({width:5,height:7});
});

it('reads JPEG start-of-frame dimensions',()=>{
 // SOI, then a filler APP0 segment, then SOF0 with height 3 width 4.
 const sof=Buffer.concat([Buffer.from([0xff,0xc0,0x00,0x11,0x08]),Buffer.from([0x00,0x03,0x00,0x04]),Buffer.from([3,1,0x11,0,2,0x11,0,3,0x11,0])]);
 const jpeg=Buffer.concat([Buffer.from([0xff,0xd8]),Buffer.from([0xff,0xe0,0x00,0x04,0x00,0x00]),sof]);
 expect(sniffImageDimensions('.jpg',jpeg)).toEqual({width:4,height:3,animated:false});
 expect(sniffImageDimensions('.jpeg',jpeg)).toEqual({width:4,height:3,animated:false});
});

it('reads WebP VP8X, VP8L and lossy VP8 dimensions',()=>{
 const vp8x=Buffer.concat([Buffer.from('RIFF'),Buffer.alloc(4),Buffer.from('WEBPVP8X'),Buffer.from([10,0,0,0,0,0,0,0]),Buffer.from([9,0,0,13,0,0])]);
 expect(sniffImageDimensions('.webp',vp8x)).toMatchObject({width:10,height:14});
 const vp8lHead=Buffer.alloc(5);vp8lHead[0]=0x2f;vp8lHead.writeUInt32LE((5-1)|((7-1)<<14),1);
 const vp8l=Buffer.concat([Buffer.from('RIFF'),Buffer.alloc(4),Buffer.from('WEBPVP8L'),Buffer.from([5,0,0,0]),vp8lHead]);
 expect(sniffImageDimensions('.webp',vp8l)).toMatchObject({width:5,height:7});
 const lossyHead=Buffer.alloc(10);lossyHead[3]=0x9d;lossyHead[4]=0x01;lossyHead[5]=0x2a;lossyHead.writeUInt16LE(9,6);lossyHead.writeUInt16LE(11,8);
 const vp8=Buffer.concat([Buffer.from('RIFF'),Buffer.alloc(4),Buffer.from('WEBPVP8 '),Buffer.from([10,0,0,0]),lossyHead]);
 expect(sniffImageDimensions('.webp',vp8)).toMatchObject({width:9,height:11});
});

it('returns null for truncated or unparseable headers and never for svg',()=>{
 expect(sniffImageDimensions('.png',Buffer.alloc(4))).toBeNull();
 expect(sniffImageDimensions('.jpg',Buffer.from([0xff,0xd8,0x00]))).toBeNull();
 expect(sniffImageDimensions('.svg',Buffer.from('<svg/>'))).toBeNull();
});

it('rejects zero dimensions and malformed dimension headers',()=>{
 expect(sniffImageDimensions('.png',png(0,2))).toBeNull();
 expect(sniffImageDimensions('.png',png(2,0))).toBeNull();
 expect(sniffImageDimensions('.png',png(2,2).subarray(0,24))).toBeNull();
 const wrongChunk=png(2,2);wrongChunk[12]=0x58;
 expect(sniffImageDimensions('.png',wrongChunk)).toBeNull();
 const zeroSof=Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xc0,0x00,0x11,0x08,0x00,0x00,0x00,0x04]),Buffer.from([3,1,0x11,0,2,0x11,0,3,0x11,0])]);
 expect(sniffImageDimensions('.jpg',zeroSof)).toBeNull();
 const lossyHead=Buffer.alloc(10);lossyHead.writeUInt16LE(9,6);lossyHead.writeUInt16LE(11,8);
 const lossy=Buffer.concat([Buffer.from('RIFF'),Buffer.alloc(4),Buffer.from('WEBPVP8 '),Buffer.from([10,0,0,0]),lossyHead]);
 expect(sniffImageDimensions('.webp',lossy)).toBeNull();
});

it('does not treat bytes inside a JPEG scan as structural dimensions',()=>{
 const sos=Buffer.from([0xff,0xd8,0xff,0xda,0x00,0x08,0x01,0x01,0x00,0x00,0x3f,0x00,0xff,0xff]);
 const fakeSof=Buffer.from([0xff,0xc0,0x00,0x11,0x08,0x00,0x03,0x00,0x04]);
 expect(sniffImageDimensions('.jpg',Buffer.concat([sos,fakeSof]))).toBeNull();
});

it('detects multi-frame GIFs and rejects malformed GIF block structure',()=>{
 const header=Buffer.concat([Buffer.from('GIF89a','ascii'),Buffer.from([1,0,1,0,0x80,0,0]),Buffer.alloc(6)]);
 const control=Buffer.from([0x21,0xf9,0x04,0x00,0x00,0x00,0x00,0x00]);
 const frame=Buffer.from([0x2c,0,0,0,0,1,0,1,0,0,0x02,0x02,0x44,0x01,0x00]);
 const trailer=Buffer.from([0x3b]);
 const single=Buffer.concat([header,control,frame,trailer]);
 const animated=Buffer.concat([header,control,frame,control,frame,trailer]);
 expect(sniffImageDimensions('.gif',single)).toEqual({width:1,height:1,animated:false});
 expect(sniffImageDimensions('.gif',animated)?.animated).toBe(true);
 expect(sniffImageDimensions('.gif',single.subarray(0,single.length-1))).toBeNull();
 const zero=Buffer.from(single);zero[6]=0;
 expect(sniffImageDimensions('.gif',zero)).toBeNull();
});
