import {headers} from 'next/headers';
import {redirect} from 'next/navigation';
import {InsiderNavigation} from './insider/navigation';
import insider from './insider/insider.module.css';
import navigation from '@/components/app-navigation.module.css';
import {ThemeControl} from '@/components/theme';
import {Brand} from '@/components/brand';
import {currentIdentity,AccountAccessError} from '@/server/auth/identity';
import styles from '../(community)/community.module.css';
export const dynamic='force-dynamic';
export const metadata={title:'Insider · Unlink',description:'Conversation-scoped workplace discussions.',robots:{index:false,follow:false},referrer:'no-referrer' as const};
export default async function InsiderLayout({children}:{children:React.ReactNode}){
 try{await currentIdentity(await headers());}catch(error){if(error instanceof AccountAccessError&&error.status===401)redirect('/sign-in');return <main className={styles.main}><h1>Insider is unavailable</h1><p>Account services could not be confirmed. Try again later.</p></main>;}
 return <div className={`${styles.shell} ${insider.scope}`}><header className={styles.header}><a className={navigation.skip} href="#app-main">Skip to content</a><div className={navigation.identity}><Brand signedIn/><span>Beta</span></div><InsiderNavigation/><ThemeControl/></header><main id="app-main" tabIndex={-1} className={styles.main}>{children}</main></div>;
}
