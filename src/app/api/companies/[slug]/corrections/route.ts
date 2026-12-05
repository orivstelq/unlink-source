import {json} from '@/server/auth/http';
// No monitored public intake exists. Do not parse, persist or forward submitted data.
export async function POST(){return json({message:'Public company correction intake is not open. No request was stored.'},503);}
