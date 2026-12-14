// Who may let a new domain, service or service instance in, and the requests waiting on them.
//
// Anyone may start a new organization: the first user to ask for its service owns it.
// After that, with `requireApproval:true` in config.jsox:
//   a new domain in an organization   needs the organization's owner, or the badge  grant-domain:<organization>
//   a new service in a domain         needs the domain's owner, or the badge        grant-service:<domain>
//   a new instance of a service       needs the service's owner, or the badge       grant-instance
// (an instance that comes back with the id it was given is not new).  Whoever approves a
// domain or service becomes its owner.
//
// The badges are made by the login server, not declared by services: every service has
// grant-instance, and carries its domain's and organization's badge when the user who made
// it could already grant at that level, so they can be handed on with the sash editor.
// A grant badge only counts on a sash of a service inside the thing it names.
//
// A request that nobody connected could approve waits; everyone who could is told when it
// arrives (if they have the profile page open) and again when one of them settles it.
//
// config.jsox:
//   requireApproval: true     // off by default: registrations are let in as they always were
//   approvalTimeout: 600      // seconds a request waits before it lapses; 0 or absent waits for good
//   approvalQuiet: 3600       // seconds a refused or lapsed request is not raised again

import {sack} from "sack.vfs"
import {debug} from "./debug.mjs"
import {config} from "./config.mjs"
import {settle} from "./userDb.mjs"
import {sameService} from "./db/Service.mjs"

export const grantTag = {
	domain( org ) { return "grant-domain:" + org; },
	service( domain ) { return "grant-service:" + domain; },
	instance: "grant-instance",
};
export const isGrantTag = ( tag )=>String( tag ).startsWith( "grant-" );

const nameOf = ( x )=>( !x ? null : ( "string" === typeof x ) ? x : ( x.name || ( x.domain && x.domain.name ) || null ) );

async function sameUser( a, b ) {
	a = await settle( a ); b = await settle( b );
	if( !a || !b ) return false;
	if( a === b ) return true;
	// an account also answers for every account that was merged into it
	const ids = ( u )=>[ u.userId, ...( ( u.absorbed instanceof Array ) ? u.absorbed.map( ( e )=>e.userId ) : [] ) ].filter( Boolean );
	const mine = ids( a );
	return ids( b ).some( ( id )=>mine.includes( id ) );
}

// does `user` wear a sash carrying `tag`, on a service that `fits`
async function wears( user, tag, fits ) {
	for( let sash of ( user.sashes || [] ) ) {
		sash = await settle( sash );
		if( sash && sash.sash && !( "badges" in sash ) ) sash = sash.sash;
		if( !sash ) continue;
		const service = await settle( sash.service );
		if( !service || !fits( service ) ) continue;
		for( let badge of ( sash.badges || [] ) ) {
			badge = await settle( badge );
			if( badge && badge.tag === tag ) return true;
		}
	}
	return false;
}

// kind "domain":   where.org      - may `user` add a domain to this organization
// kind "service":  where.domain   - a service to this domain
// kind "instance": where.service  - an instance to this service
export async function mayGrant( user, kind, where ) {
	if( !user || user.guest ) return false;
	if( kind === "domain" ) {
		const org = where.org;
		if( await sameUser( org.createdBy, user ) ) return true;
		return wears( user, grantTag.domain( org.name ), ( s )=>{ const o = s.domain && s.domain.org; return !!o && o.name === org.name; } );
	}
	if( kind === "service" ) {
		const domain = where.domain, name = nameOf( domain );
		if( await sameUser( domain.createdBy || ( domain.domain && domain.domain.createdBy ), user ) ) return true;
		return wears( user, grantTag.service( name ), ( s )=>nameOf( s.domain ) === name );
	}
	if( kind === "instance" ) {
		const service = where.service;
		if( await sameUser( service.createdBy, user ) ) return true;
		return wears( user, grantTag.instance, ( s )=>sameService( s, service ) );
	}
	return false;
}

// the badges the login server puts on a service's master sash
export async function builtinBadges( service, creator ) {
	const domain = service.domain, org = domain && domain.org;
	const out = {};
	out[grantTag.instance] = { name:"Authorize instances", description:"Approve a new instance of this service" };
	creator = await settle( creator );
	if( creator && domain && nameOf( domain ) && await mayGrant( creator, "service", { domain } ) )
		out[grantTag.service( nameOf( domain ) )] = { name:"Authorize services", description:"Approve a new service in " + nameOf( domain ) };
	if( creator && org && org.name && await mayGrant( creator, "domain", { org } ) )
		out[grantTag.domain( org.name )] = { name:"Authorize domains", description:"Approve a new domain in " + org.name };
	return out;
}

// what a service declares, without anything that looks like one of ours
export function declaredBadges( badges ) {
	const out = {};
	if( badges && "object" === typeof badges )
		for( const tag in badges ) {
			if( isGrantTag( tag ) ) { debug( "A service may not declare the badge", tag, "; ignored" ); continue; }
			out[tag] = badges[tag];
		}
	return out;
}

// ---- requests waiting for someone -----------------------------------------------------

const pending = new Map();   // id -> entry
const watchers = new Set();  // { ws, user }: profile pages that are open
const quiet = new Map();     // what was refused or lapsed -> when it may be raised again
const admitted = new WeakSet(); // sockets whose registration was let in as a new domain/service

export function addressOf( ws ) {
	return ( ws && ( ( ws.connection && ws.connection.remoteAddress ) || ( ws.ws && ws.ws.connection && ws.ws.connection.remoteAddress ) ) ) || "";
}
export function admit( ws ) { if( ws ) admitted.add( ws ); }
export function isAdmitted( ws ) { return !!ws && admitted.has( ws ); }

const shown = ( e )=>( { id:e.id, kind:e.kind, org:e.org, domain:e.domain, service:e.service
                       , description:e.description || "", address:e.address || "", since:e.since } );
const quietKey = ( info )=>[ info.kind, info.org, info.domain, info.service, info.address || "" ].join( "|" );

function tell( watcher, msg ) {
	try { watcher.ws.send( sack.JSOX.stringify( msg ) ); } catch( err ) { /* that page has gone */ }
}

// A profile page opened or closed.
export function watch( ws, user ) {
	const watcher = { ws, user };
	watchers.add( watcher );
	return ()=>watchers.delete( watcher );
}

// info: { kind, org, domain, service, description, address, ws }
// handlers: { may( user ) -> bool, approve( user ) -> anything, refuse() }
// `holder` is any object that stands for the thing waiting (asked for twice, raised once).
export function requestApproval( holder, info, handlers ) {
	const until = quiet.get( quietKey( info ) );
	if( holder.approval ) {
		// still waiting, or refused and inside the quiet time: nothing new to raise
		const old = holder.approval;
		if( pending.has( old.id ) || ( until && until > Date.now() ) ) return old;
		holder.approval = null;
	}
	const entry = Object.assign( { id:sack.Id(), since:new Date(), notified:new Set(), timer:null, holder, silent:false }, info, handlers );
	holder.approval = entry;
	if( until && until > Date.now() ) { entry.silent = true; return entry; } // refused a while ago: wait, ask nobody
	pending.set( entry.id, entry );
	debug( "Waiting for approval:", entry.kind, entry.org, entry.domain, entry.service, entry.address );
	for( const watcher of watchers )
		entry.may( watcher.user ).then( ( ok )=>{
			if( !ok || !pending.has( entry.id ) ) return;
			entry.notified.add( watcher );
			tell( watcher, { op:"approval", request:shown( entry ) } );
		} ).catch( ( err )=>console.log( "approval check failed:", err ) );
	const seconds = Number( config.approvalTimeout ) || 0;
	if( seconds > 0 ) entry.timer = setTimeout( ()=>finish( entry, "timeout", null, true ), seconds * 1000 );
	return entry;
}

function finish( entry, outcome, by, hush ) {
	if( !pending.delete( entry.id ) ) return;
	if( entry.timer ) clearTimeout( entry.timer );
	if( hush ) {
		quiet.set( quietKey( entry ), Date.now() + ( Number( config.approvalQuiet ) || 3600 ) * 1000 );
		entry.silent = true; // the registration goes on waiting, without asking again
		try { entry.refuse && entry.refuse(); } catch( err ) { console.log( "refusing a request failed:", err ); }
	} else if( outcome === "cancelled" ) entry.holder.approval = null;
	// everyone who was asked, and anyone who has since opened the page and seen it listed
	for( const watcher of watchers ) tell( watcher, { op:"approvalDone", id:entry.id, outcome, by: by ? by.name : null } );
}

// the requests `user` could settle
export async function pendingFor( user ) {
	const list = [];
	if( !user || user.guest ) return list;
	for( const entry of pending.values() )
		if( await entry.may( user ).catch( ()=>false ) ) list.push( shown( entry ) );
	return list;
}

// is something waiting for approval under this domain and service name
export function isWaiting( domain, service ) {
	for( const entry of pending.values() ) if( entry.domain === domain && entry.service === service ) return true;
	return false;
}

export async function decide( id, user, ok ) {
	const entry = pending.get( id );
	if( !entry ) return { ok:false, error:"That request has already been settled." };
	if( !( await entry.may( user ) ) ) return { ok:false, error:"You may not settle that request." };
	if( !ok ) { finish( entry, "refused", user, true ); return { ok:true, outcome:"refused" }; }
	// out of the list first, so a second approval cannot run alongside this one
	pending.delete( entry.id );
	try { await entry.approve( user ); }
	catch( err ) {
		console.log( "approving a request failed:", err );
		pending.set( entry.id, entry );
		return { ok:false, error:"The request could not be completed." };
	}
	pending.set( entry.id, entry );
	finish( entry, "approved", user, false );
	return { ok:true, outcome:"approved" };
}

// the socket that was waiting went away
export function cancelFor( ws ) {
	for( const entry of [ ...pending.values() ] )
		if( entry.ws === ws || ( ws && entry.ws === ws.ws ) || ( entry.ws && entry.ws.ws === ws ) ) finish( entry, "cancelled", null, false );
}
