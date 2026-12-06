import {expect,it} from 'vitest';
import {sniffImageDimensions} from '../packages/workspace/image-dimensions.ts';

// A valid minimal PNG signature+IHDR whose header declares the given size.
const png=(width:number,height:number,aclt=false)=>{
 const ihdr=Buffer.alloc(25);ihdr.writeUInt32BE(13,0);ihdr.write('IHDR',4,'ascii');ihdr.writeUInt32BE(width,8);ihdr.writeUInt32BE(height,12);
 const chunks=[Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),ihdr])];
 if(aclt){const ctl=Buffer.alloc(16);ctl.writeUInt32BE(4,0);ctl.write('acTL',4,'ascii');chunks.push(ctl);}
 return Buffer.concat(chunks);
};

it('reads PNG IHDR dimensions and detects animated PNGs',()=>{
 expect(sniffImageDimensions('.png',png(2,2))).toEqual({width:2,height:2,animated:false});
 expect(sniffImageDimensions('.png',png(20000,20000))).toEqual({width:20000,height:20000,animated:false});
 expect(sniffImageDimensions('.png',png(100,100,true))?.animated).toBe(true);
 expect(sniffImageDimensions('.png',png(100,100))?.animated).toBe(false);
});

it('reads GIF logical screen dimensions',()=>{
 const gif=Buffer.from('GIF89a'+String.fromCharCode(5,0,7,0)+'        ','binary');
 expect(sniffImageDimensions('.gif',gif)).toMatchObject({width:5,height:7});
});

it('reads JPEG start-of-frame dimensions',()=>{
 // SOI, then a filler APP0 segment, then SOF0 with height 3 width 4.
 const sof=Buffer.concat([Buffer.from([0xff,0xc0,0x00,0x11,0x08]),Buffer.from([0x00,0x03,0x00,0x04])]);
 const jpeg=Buffer.concat([Buffer.from([0xff,0xd8]),Buffer.from([0xff,0xe0,0x00,0x04,0x00,0x00]),sof]);
 expect(sniffImageDimensions('.jpg',jpeg)).toEqual({width:4,height:3,animated:false});
 expect(sniffImageDimensions('.jpeg',jpeg)).toEqual({width:4,height:3,animated:false});
});

it('reads WebP VP8X, VP8L and lossy VP8 dimensions',()=>{
 const vp8x=Buffer.concat([Buffer.from('RIFF'),Buffer.alloc(4),Buffer.from('WEBPVP8X'),Buffer.from([10,0,0,0,0,0,0,0]),Buffer.from([9,0,0,13,0,0])]);
 expect(sniffImageDimensions('.webp',vp8x)).toMatchObject({width:10,height:14});
 const vp8lHead=Buffer.alloc(5);vp8lHead[0]=0x2f;vp8lHead.writeUInt32LE((5-1)|((7-1)<<14),1);
 const vp8l=Buffer.concat([Buffer.from('RIFF'),Buffer.alloc(4),Buffer.from('WEBPVP8L'),Buffer.alloc(4),vp8lHead]);
 expect(sniffImageDimensions('.webp',vp8l)).toMatchObject({width:5,height:7});
 const lossyHead=Buffer.alloc(10);lossyHead.writeUInt16LE(9,6);lossyHead.writeUInt16LE(11,8);
 const vp8=Buffer.concat([Buffer.from('RIFF'),Buffer.alloc(4),Buffer.from('WEBPVP8 '),Buffer.alloc(4),lossyHead]);
 expect(sniffImageDimensions('.webp',vp8)).toMatchObject({width:9,height:11});
});

it('returns null for truncated or unparseable headers and never for svg',()=>{
 expect(sniffImageDimensions('.png',Buffer.alloc(4))).toBeNull();
 expect(sniffImageDimensions('.jpg',Buffer.from([0xff,0xd8,0x00]))).toBeNull();
 expect(sniffImageDimensions('.svg',Buffer.from('<svg/>'))).toBeNull();
});
