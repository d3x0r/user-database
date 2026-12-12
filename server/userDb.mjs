
const debug_ = false;  // controls logging... 

import {sack} from "sack.vfs"
import {Events} from "sack.vfs/Events2" 
import {ObjectStorage} from "sack.vfs/object-storage"
import {StoredObject} from "sack.vfs/object-storage-object"
const JSOX=sack.JSOX;
const stringifier = JSOX.stringifier();
import {config} from "./config.mjs";
import {BloomNHash} from "sack.vfs/bloomnhash"
import {SlabArray}  from "sack.vfs/slab-array"
import {handleRequest as socketHandleRequest} from "@d3x0r/socket-service";

export {StoredObject};

let inited = false;
let initResolve = null;

const configObject = {
	accountId : null,
	nameId : null,
	emailId : null,
	reconnectId : null,
	serviceDataId : null,
	identityId : null,
	clientId : null,
	orgId : null,
	domainId : null,
	actAs : null,
	actIn : null,
	actBy : null,
};

// A `~or` reference revived from storage is a promise that does NOT load by itself; the
// store only resolves it when the record is loaded some other way or when map() asks
// for it.  Await references through this, never directly.
export async function settle( v ) {
	if( !( v instanceof Promise ) ) return v;
	if( l.storage ) return await l.storage.map( v );
	return await v;
}

export const l = {
	ids : configObject,
	account   : null,
	name      : null,
	email     : null,
	reconnect : null,
	serviceData : null, // UID -> ServiceData; what a service keeps against a user
	identity : null, // "provider:subject" -> User; who a provider's sign-in belongs to
	clients : null,
	orgs : null,
	domains : null,
	actAs : null, // relates user ids that user can act As (inhertis rights of act-as )
	actIn : null, // relates user ids that user belong to (inherit all rights of in)
	actBy : null, // relates user ids that a user can be enacted by
	storage : null,
	authorizing : new Map(),
	expectedUsers : new Map(), // UID -> User, for services hosted in this process (profile/admin)
	registrations : [], // these are for orgs that do not exist yet... waiting for someone to ask for it.
};


let initializing = new Promise( (res,rej)=>{
	initResolve = res;
	if( l.storage ) {
		res();
		console.log( "Already initalized before...." );
	}
} ).then( ()=>{
	inited = true;
} );

// - - -  - - - - - - - -  -- - - - - - - ---  -- - - - - - - - - - -  -- - - - - -- -

import {UniqueIdentifier} from "./db/UniqueIdentifier.mjs"
export {UniqueIdentifier};
// - - -  - - - - - - - -  -- - - - - - - ---  -- - - - - - - - - - -  -- - - - - -- -

import { StoredSash,sashToJSOX, sashFromJSOX, Sash, SashAlias } from "./db/Sash.mjs";
export { Sash, SashAlias };
// - - -  - - - - - - - -  -- - - - - - - ---  -- - - - - - - - - - -  -- - - - - -- -

import {Badge} from "./db/Badge.mjs"
export {Badge};

// - - -  - - - - - - - -  -- - - - - - - ---  -- - - - - - - - - - -  -- - - - - -- -

import { StoredOrganization,orgFromJSOX,Organization } from "./db/Organization.mjs";
export {Organization};

// - - -  - - - - - - - -  -- - - - - - - ---  -- - - - - - - - - - -  -- - - - - -- -

import { StoredDomain, domainFromJSOX, createInitialDomain, Domain } from "./db/Domain.mjs";
export {Domain};

// - - -  - - - - - - - -  -- - - - - - - ---  -- - - - - - - - - - -  -- - - - - -- -

import { StoredService,ServiceInstance,serviceToJSOX, Service, sameService } from "./db/Service.mjs";
export { Service } 

import {User} from "./db/User.mjs"
export {User}

// - - -  - - - - - - - -  -- - - - - - - ---  -- - - - - - - - - - -  -- - - - - -- -

function getUser(id) {
	return User.get( id ); // is async
} 
async function getIdentifier(){
	const unique = new UniqueIdentifier();
	unique.key = sack.Id();
	unique.hook( storage );
	unique.store();
	await UserDb.addIdentifier( unique);
	return unique;
}
async function makeIdentifier(id){
	const unique = new UniqueIdentifier();
	unique.key = id;
	unique.hook( storage );
	unique.store();
	await UserDb.addIdentifier( unique);
	return unique;
}



import {Device} from "./db/Device.mjs"
export {Device}

import {ServiceData} from "./db/ServiceData.mjs"
export {ServiceData}


async function userActsAs( user, act ) {
	const active = l.actAs.get( user );
	if( active ) {
		active.push( act );
	}else {
		const array = new SlabArray(l.actAs.storage);
		array.push( active );
		l.actAs.set( user, array )
	}
	
	const users = l.actBy.get( act );
	if(users )
		users.push( user );
	else {
		const array = new SlabArray(l.actAs.storage);
		array.push( user );
		l.actBy.set( act, array )
	}

}

async function userActsIn( user, group ) {
	const active = l.actIn.get( group );
	if( active ) {
		active.push( group );
	}else {
		const array = new SlabArray(l.actAs.storage);
		array.push( user );
		l.actIn.set( user, [ group ] )
	}


}

// - - -  - - - - - - - -  -- - - - - - - ---  -- - - - - - - - - - -  -- - - - - -- -

const encoders = [ 
	  { tag:  "~U", p:User, f: null }
	, { tag:  "~D", p:Device, f: null }
	, { tag:  "~I", p:UniqueIdentifier, f: null } 
	, { tag:  "~O", p:Organization, f: null }
	, { tag: "~Dm", p:Domain, f: null }
	, { tag:"~Svc", p:Service, f: serviceToJSOX }
	, { tag:"~SvI", p:ServiceInstance, f:null }
	, { tag:"~Ssh", p:Sash, f:sashToJSOX  }
	, { tag:  "~B", p:Badge, f:null  }
	, { tag: "~SD", p:ServiceData, f:null  }
];

const eventMap = {};

class UserDb extends Events {
	User;
	Device;
	UniqueIdentifier;
	socketHandleRequest;

	static async hook( storage ) {
		l.storage = storage;
		BloomNHash.hook( storage );
		console.trace( "------------- HOOK USER DATABASE --------------- ");
		//jsox.fromJSOX( "~T", TextureMsg, buildTexturefromJSOX );
		encoders.forEach( e=>stringifier.toJSOX( e.tag, e.p, e.f ) );

		storage.addEncoders( encoders );
		storage.addDecoders( [ { tag:"~U", p:User, f: null }
			, { tag:  "~D", p:Device, f: null }
			, { tag:  "~I", p:UniqueIdentifier, f: null } 
			, { tag:  "~O", p:StoredOrganization, f: orgFromJSOX }
			, { tag: "~Dm", p:StoredDomain, f: domainFromJSOX }
			, { tag:"~Svc", p:StoredService, f: Service.serviceFromJSOX }
			, { tag:"~SvI", p:ServiceInstance, f:null }
			, { tag:"~Ssh", p:StoredSash, f:sashFromJSOX  }
			, { tag:  "~B", p:Badge, f:null  }
			, { tag: "~SD", p:ServiceData, f:null  }
	 	] );

		const root = await storage.getRoot();
		if( root.find( "userdb.config.jsox" ) ) {
			//console.log( "Test:", root.exists( "userdb.config.jsox" ) );
			const file = await root.open( "userdb.config.jsox" )
			const obj = await file.read()
			Object.assign( l.ids, obj );
                        
			l.clients   = await storage.get( l.ids.clientId );
			l.email     = await storage.get( l.ids.emailId );
			// email is now just a recovery hash (forgot login, secondary password to reset password)
			//l.email.caseInsensitive = true;
			l.account   = await storage.get( l.ids.accountId );
			//console.log( "reloading account map?", l.account, l.ids );
			l.account.caseInsensitive = true;
			if( l.ids.nameId) 
				l.name      = await storage.get( l.ids.nameId );
			else {
				l.name      = new BloomNHash();
				l.name.hook( storage );
				l.ids.nameId      = await l.name.store();
			}
			l.name.caseInsensitive = true;
			l.reconnect = await storage.get( l.ids.reconnectId );

			l.orgs      = await storage.get( l.ids.orgId );
			l.orgs.caseInsensitive = true;
			l.domains   = await storage.get( l.ids.domainId );
			l.domains.caseInsensitive = true;

			// indexes a database from before they existed does not have: add and remember them
			let added = false;
			if( l.ids.serviceDataId )
				l.serviceData = await storage.get( l.ids.serviceDataId );
			else {
				l.serviceData = new BloomNHash();
				l.serviceData.hook( storage );
				l.ids.serviceDataId = await l.serviceData.store();
				added = true;
			}
			if( l.ids.identityId )
				l.identity = await storage.get( l.ids.identityId );
			else {
				l.identity = new BloomNHash();
				l.identity.hook( storage );
				l.ids.identityId = await l.identity.store();
				added = true;
			}
			// an existing file only takes new content as text (an object write just re-stores the folder)
			if( added ) await file.write( JSOX.stringify( l.ids ) );

		} else {
			//console.log( "User Db Config ERR:", err );
			const file = await root.create( "userdb.config.jsox" );
			
			l.clients   = new BloomNHash();
			l.clients.hook( storage );
			l.account   = new BloomNHash();
			l.account.caseInsensitive = true;
			l.account.hook( storage );
			l.name      = new BloomNHash();
			l.name.caseInsensitive = true;
			l.name.hook( storage );
			l.email     = new BloomNHash();
			// email is now just a recovery hash (forgot login, secondary password to reset password)
			//l.email.caseInsensitive = true;
			l.email.hook( storage );
			l.reconnect = new BloomNHash();
			l.reconnect.hook( storage );

			l.domains = new BloomNHash();
			l.domains.caseInsensitive = true;
			l.domains.hook( storage );
			l.orgs    = new BloomNHash();
			l.orgs.caseInsensitive = true;
			l.orgs.hook( storage );
			l.serviceData = new BloomNHash();
			l.serviceData.hook( storage );
			l.identity = new BloomNHash();
			l.identity.hook( storage );

			l.ids.clientId    = await l.clients.store();
			l.ids.accountId   = await l.account.store();
			l.ids.nameId      = await l.name.store();
			l.ids.emailId     = await l.email.store();
			l.ids.reconnectId = await l.reconnect.store();
			l.ids.orgId       = await l.orgs.store();
			l.ids.domainId    = await l.domains.store();
			l.ids.serviceDataId = await l.serviceData.store();
			l.ids.identityId = await l.identity.store();
			//console.log( "Write?", l.ids );
			file.write( l.ids );
		}
		if( initResolve )
			initResolve();
		else console.log( "Init never resolves...." );
	}
	static get stringifier() {
		const stringifier = JSOX.stringifier();
		encoders.forEach( e=>stringifier.toJSOX( e.tag, e.p, e.f ) );
		return stringifier;
	}
	static getUser(args){
		return getUser(args);
	}
	static async isEmailUsed( email ) {
		// this is just used for a check 'if used'
		return !(await l.email.get( email ));
	}
	static async isNameUsed( name ) {
		// this is just used for a check 'if used'
		return !!(await l.name.get( name ));
	}
	static async isAccountUsed( account ) {
		// this is just used for a check 'if used'
		return !!(await l.account.get( account ));
	}
	static async getIdentifier( i ) {
		if( i ) {
			console.log( "clients to get ID fails?", i );
			return l.clients.get( i ).then( (id)=>{
				if( !id ) {
					console.trace( "Why did something get id null?", i, id );
				}
				if( id && !id.id ){
					console.log( "make sure we update to be a stored object?");
					debugger;
					id.store();
					l.clients.store();
				}
				return id;
			});
		}
		return getIdentifier();
	}
	static async makeIdentifier( i ) {
		return makeIdentifier(i);
	}
   static async addIdentifier( i ) {
		
       return l.clients.set( i.key, i );
   }
   static async getOrg( i ) {		
       	return l.orgs.get( i.key, i );
   }
	static saveContinue(user, id){
		if( user.next_login )
			l.reconnect.delete( user.next_login );
		console.log( "Save Continue - puts reconnect into database: ", id, user );
		l.reconnect.set( id, user );
		user.next_login = id;
		return user.store();
	}
	// logging out: the key the browser was holding no longer opens the account
	static forgetContinue( user ) {
		if( !user.next_login ) return;
		l.reconnect.delete( user.next_login );
		user.next_login = null;
		return user.store();
	}
	static async resume( id ) {
		const user = await l.reconnect.get( id );
		return user;
	}

	// register a service... this essentially blocs 
	static async getService( ws, service ) {
		console.log( 'this is called when a service registers...', "(service)",service.service, service.description )
		function defer(why) {
			console.log( "Service:", service.description, " has to wait for registration...", why==2?"Service request pending":why);
			const reg = { p:null, res:null,rej:null,msg:service,ws:ws };
			reg.p = new Promise( (res,rej)=>{
				reg.res = res; reg.rej=rej;
			} );
			//console.log( "Adding pending registration of Org", reg)
			l.registrations.push( reg );
			return reg.p;
		}
		//if( !ws.state.user ) return defer();
		//console.log( "GET (registration?) service:", ws.connection.remoteAddress, service.description );
		const org = await Organization.get( service.org );
		if( !org ) return defer(0);
		// a domain nobody has made yet waits for a user, like a new organization does
		// ( getDomain would try to make it here, with nobody to make it for )
		if( !org.domains.find( ( d )=>d && d.name === service.domain ) && !( await l.domains.get( service.domain ) ) ) return defer(1);
		const dmn = await org.getDomain( service.domain );
		if( !dmn ) return defer(1);
		
		const oldService = await dmn.getService( service.service, null );
		if( !oldService ) return defer(2);
		
		//console.log( "Resulting with service( unless defeerred)" );
		return oldService;
	}
	static async requestService( domain, service, forUser ) {

		let oldDomain = await l.domains.get( domain );
		if( !oldDomain ) {
			// don't allow guests to create services.
			if( !config.allowGuestServices && forUser.guest ){
				//console.log( "Guests cannot create services..." );
				return null;
			}
		}
		//console.log( "Domain:", domain, oldDomain, forUser );
		// this is actually check pending registrations (which might only be a service and not a domain.)
		const created = await createInitialDomain( domain, service, forUser );

		// re-fetch domain in case it was just created above
		if( !oldDomain ) oldDomain = await l.domains.get( domain );

		debug_ && console.log( "Have a domain now, doncha?", domain, service, oldDomain );
		// a service created just now from a pending registration is the answer; don't
		// depend on the domain index having been written yet to find it again.
		const oldService = created || await oldDomain?.getService( service, forUser );
		if( created && !oldDomain ) oldDomain = created.domain || true;
		if( !oldDomain || !oldService ) {
			// don't allow guests to create services.

			if( !config.allowGuestServices && forUser.guest ){
				//console.log( "Guests cannot create services..." );
				return null;
			}
			
			//console.trace( "Failed to find service...", domain, service );
			return undefined;
		} /*else {
			// it might still be pending registration....
			
			console.log( 'already exists, but registrations:', l.registrations, dom.services );
		}*/
		//return oldService;
		// Ensure non-guest users have a sash for this service.
		// First user (creator) already received the master sash via makeBadges().
		// Subsequent users get a clone of the service's default sash on first access.
		if( forUser && !forUser.guest ) {
			let hasSash = false;
			for( const s of forUser.sashes ) {
				const sash = await settle( s );
				if( sash && sameService( sash.service, oldService ) ) { hasSash = true; break; }
			}
			// Subsequent users share the service's defaultSash object so badge
			// edits by the admin propagate to everyone wearing it.
			if( !hasSash && oldService.defaultSash ) {
				forUser.addSash( oldService.defaultSash );
			}
		}
		const inst = oldService.getConnectedInstance();
		console.log( "forUser", forUser, inst );
		return inst;
	}

	static async grant( id, key, addr ) {
		const auth = l.authorizing.get( id );
		if( auth ) {
			auth.res( {key:key,addr:addr} );
		} else {
			console.trace( "Why is somoene granting authorization that wasn't requested?", id, key, addr );
		}
	}
}


Object.freeze( UserDb );
export {configObject as config};
export { UserDb, initializing as go } ;
