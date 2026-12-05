export const metadata={title:'Insider moderation review · Unlink'};
import {InsiderModeration} from "../view";
export default async function Page({params}:{params:Promise<{id:string}>}){return <InsiderModeration id={(await params).id}/>;}
