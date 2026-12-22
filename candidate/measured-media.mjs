// Pure source policy for an already measured, authorized media file.
// No file paths, account credentials, URLs, or caller-requested tier are inputs.
export function measuredMediaFacts(mime, measuredBitrate) {
 const named=typeof mime==='string'?mime.split(';',1)[0].trim().toLowerCase():'';
 const format=['application/ogg','audio/ogg','audio/vorbis','audio/opus'].includes(named)?'ogg':
   named==='audio/mp4'?'m4a':named==='audio/mpeg'?'mp3':null;
 const bitrate=Number.isInteger(measuredBitrate)&&measuredBitrate>=1&&measuredBitrate<=2000000?measuredBitrate:null;
 return {format,bitrate,tier:!format||bitrate===null?null:bitrate>=256000?'high':'standard'};
}
