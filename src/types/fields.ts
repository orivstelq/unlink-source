import type { PublicRoom } from "./public";
export type PublicField={id:string;slug:string;name:string;description:string;displayOrder:number};
export type DirectoryRoom=PublicRoom&{shared:boolean};
