import assert from 'node:assert/strict';
import sharp from 'sharp';
import {writeFile} from 'node:fs/promises';
import {performance} from 'node:perf_hooks';
import {processImage} from '../src/lib/image-processing';
import {latencyDistribution} from './performance-stats';
const width=1600,height=1000,pixels=Buffer.alloc(width*height*3);
for(let y=0;y<height;y++)for(let x=0;x<width;x++){const value=(Math.floor(x/32)+Math.floor(y/32))%2?[57,40,29]:[255,255,255];const offset=(y*width+x)*3;for(let channel=0;channel<3;channel++)pixels[offset+channel]=value[channel];}
const results=[];
for(const format of ['jpeg','png','webp'] as const){
 const source=await sharp(pixels,{raw:{width,height,channels:3}}).toFormat(format).toBuffer(),times:number[]=[];let outputBytes=0;
 await processImage(source,`image/${format}`);
 for(let batch=0;batch<3;batch++)await Promise.all([0,1].map(async()=>{const start=performance.now(),output=await processImage(source,`image/${format}`);times.push(performance.now()-start);assert.equal(output.width,width);assert.equal(output.height,height);assert.equal((await sharp(output.data).metadata()).exif,undefined);outputBytes=output.data.length;}));
 results.push({format,inputBytes:source.length,outputBytes,concurrency:2,latency:latencyDistribution(times)});
}
const result={syntheticOnly:true,productionScaleClaim:false,sharp:sharp.versions.sharp,node:process.version,platform:process.platform,arch:process.arch,dataset:{width,height,pixels:width*height,pattern:'two-colour 32px checkerboard; not representative photos'},results,limitations:'Warm in-memory decoder/encoder only; six samples per format, two jobs at once. Excludes HTTP, auth, SQL, disk, WAN, real photos, isolation and production load.'};
await writeFile('docs/media-performance-baseline.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
