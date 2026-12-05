export const metadata={title:'Insider conversation · Unlink'};
import {InsiderView} from "../view";
export default async function Page({params}:{params:Promise<{id:string}>}){return <InsiderView view="thread" id={(await params).id}/>;}
