import {whenLoaded} from "sack.vfs/object-storage"
import {debug} from "../debug.mjs"
import {sack} from "sack.vfs"
const JSOX = sack.JSOX;

import { Domain,StoredDomain } from "./Domain.mjs";
import {User} from "./User.mjs"
import {UserDb,l,StoredObject} from "../userDb.mjs"

export class StoredOrganization{
	orgId = null;
	name = null;
	createdBy = null;
	domains = [];
	org = new Organization();
	constructor() {

	}
}

export function orgFromJSOX(field,val) {
	try {
	if( !field ) {
		this.org.domains.forEach( domain=>whenLoaded( domain, domain=>( ( domain instanceof StoredDomain ) ? domain.domain.set( this ) : domain.set( this ) ) ) );
		return this.org;
	}
	return this.org[field] = val;
	}catch(err) { console.log( "ORG REVIVAL EXCEPTION:", err ); }
}

export class Organization  extends StoredObject{
	orgId = null;
	name = null;
	createdBy = null;
	domains = [];
	#registrations = [];
	//members = new SlabArray( l.storage );
	constructor() {
		super( l.storage );
	}

	async store() {
		await super.store();
		await l.orgs.set( this.name, this ); 
		//for( n = 0; 
	}

	// get a badge for this org.
	// users have sashes with badges 
	//  after getting a badge, then user's active sash should be used.
	// 
	async getBadge( name, forUser ) {
		const badge = this.badges.find( badge=>badge.name===name );	
		if( !badge ) {
			
		}
	}

	async addDomain( msg ){
		const reg = { p:null, res:null,rej:null,msg:msg };
		reg.p = new Promise( (res,rej)=>{
			reg.res = res; reg.rej=rej;
		} );
		debug( "Adding domain to Org private", reg );
		this.#registrations.push( reg );
		return reg.p;
	}
	async getDomain( name, forUser ) {
		//console.log( "Org is still pending???", this.domains, this );
		const domain = this.domains.find( domain=>domain.name===name );	
		if( !domain ) {
			// Clients request services by (domain, service) with no org, so a domain name
			// resolves through the l.domains index and must map to exactly one Domain.
			// If another org already registered this name (two service.jsox files with
			// different org names, say), attach that Domain here instead of forking a
			// second one that the index would then hide.
			const existing = await l.domains.get( name );
			if( existing ) {
				debug( "Domain", name, "already exists under another org; sharing it with", this.name );
				this.domains.push( existing );
				this.store();
				return existing;
			}
			debug( "Creating domain" );
			const newDomain = new Domain().set( this, name, forUser );
			this.domains.push( newDomain );
			await newDomain.store(); // also writes the l.domains name index
			this.store();
			UserDb.on( "newDomain", newDomain );
			return newDomain;
		} else {
			return domain;
		}
	}

	static async get( name, forClient ) {
		const org = await l.orgs.get( name );
		if( !org && forClient ){
			const org = await Organization.new( name, forClient );
			return org;
		}
		return org;
	}
	
	
	
	static async new( name, forUser ) {
		if( !(forUser instanceof User ) ) 
			throw new Error( "Required object User incorrect." + JSOX.stringify(forUser ) );
		debug( "Creating Org" );
		const org = new Organization();
		org.name = name;
		org.createdBy = forUser;
		org.orgId = sack.Id();
	
		return org.store().then( (id)=>org );
	}
	
}

