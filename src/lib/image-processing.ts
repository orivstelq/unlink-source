import sharp from 'sharp';
import {IMAGE_LIMITS} from './media-policy';
export class ImageInputError extends Error{}
export async function processImage(input:Buffer,mime:string){
 if(!input.length||input.length>IMAGE_LIMITS.bytes)throw new ImageInputError('Choose an image of at most 5 MiB.');
 const format=input.subarray(0,3).equals(Buffer.from([255,216,255]))?'jpeg':input.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'png':input.subarray(0,4).toString()==='RIFF'&&input.subarray(8,12).toString()==='WEBP'?'webp':null;
 if(!format||mime!==`image/${format}`)throw new ImageInputError('Only genuine JPEG, PNG and WebP images are accepted; the file type must match.');
 try{
  sharp.cache(false);sharp.concurrency(1);
  const options={failOn:'warning',limitInputPixels:IMAGE_LIMITS.pixels,sequentialRead:true} as const;
  const metadata=await sharp(input,options).metadata();
  if(metadata.format!==format||!metadata.width||!metadata.height||metadata.width>IMAGE_LIMITS.dimension||metadata.height>IMAGE_LIMITS.dimension||metadata.width*metadata.height>IMAGE_LIMITS.pixels||(metadata.pages??1)!==1)throw new Error('Invalid dimensions or animation');
  const {data,info}=await sharp(input,options).autoOrient().resize({width:IMAGE_LIMITS.outputDimension,height:IMAGE_LIMITS.outputDimension,fit:'inside',withoutEnlargement:true}).webp({quality:82,effort:3}).timeout({seconds:5}).toBuffer({resolveWithObject:true});
  if(!data.length||data.length>IMAGE_LIMITS.bytes)throw new Error('Output too large');
  return {data,width:info.width,height:info.height};
 }catch{throw new ImageInputError('This image could not be safely decoded. Use a still image up to 8192 pixels per side and 20 megapixels.');}
}
