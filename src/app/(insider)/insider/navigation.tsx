'use client';
import Link from 'next/link';import{usePathname}from'next/navigation';
import common from '../../(community)/community.module.css';import styles from './insider.module.css';
export function InsiderNavigation(){const path=usePathname();return <nav className={`${common.nav} ${styles.navigation}`} aria-label="Insider">{[['/insider','Discussions'],['/insider/new','Start a discussion'],['/insider/mine','Your contributions'],['/feed','Community feed'],['/me','Account']].map(([href,label])=><Link key={href} href={href} prefetch={false} aria-current={path===href?'page':undefined}>{label}</Link>)}</nav>;}
