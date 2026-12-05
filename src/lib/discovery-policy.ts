import { createHash } from "node:crypto";
import { parseFeedQuery } from "./feed-policy";
import { PostInputError } from "./post-policy";
import { publicSearchText } from "./search-policy";
import { fieldSlug } from "./field-policy";
import { SEARCH_TYPES,type SearchType } from "../types/discovery";
export { SEARCH_TYPES,type SearchType } from "../types/discovery";
export function discoveryQuery(query: URLSearchParams) {
 if([...query.keys()].some(key=>!["q","type","field","format","limit","cursor"].includes(key)) || ["q","type","field","format","limit","cursor"].some(key=>query.getAll(key).length>1)) throw new PostInputError("Invalid discovery query.");
 const {q,tsquery}=publicSearchText(query.get("q")??"");
 const type=query.get("type") ?? "posts";
 if(!SEARCH_TYPES.includes(type as SearchType)) throw new PostInputError("Use a supported result type.");
 const field=query.get("field")||null;if(field)fieldSlug(field);
 if(field&&!["posts","rooms"].includes(type))throw new PostInputError("Field filters apply to posts and Rooms.");
 const format=query.get('format')||null;if(format&&(type!=='posts'||!['field-note','crossroads'].includes(format)))throw new PostInputError('Post formats apply to supported public posts only.');
 const scope=`search:${type}:${createHash("sha256").update(format?JSON.stringify([q.toLowerCase(),field,format]):field?JSON.stringify([q.toLowerCase(),field]):q.toLowerCase()).digest("hex").slice(0,16)}`;
 const pageQuery=new URLSearchParams();for(const key of ["limit","cursor"])if(query.has(key))pageQuery.set(key,query.get(key)!);
 const page=parseFeedQuery(pageQuery,scope);
 if(!q && page.cursor)throw new PostInputError("Enter search terms before using a result cursor.");
 return {q,type:type as SearchType,field,format,scope,tsquery,...page};
}
