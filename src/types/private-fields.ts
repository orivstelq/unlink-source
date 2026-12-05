import type { DirectoryRoom } from "./fields";
export const FIELD_CONTEXT_HEADER="X-Unlinked-Fields-Context";
export type OwnFields={version:number;fields:{id:string;slug:string;name:string;active:boolean}[]};
export type FollowingRooms={version:number;hasFields:boolean;items:DirectoryRoom[];nextCursor:string|null};
