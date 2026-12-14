
import { SaltyRNG } from "/node_modules/@d3x0r/srg2/salty_random_generator2.mjs"
import { popups } from "/node_modules/@d3x0r/popups2/popups.js"
import { profileState } from "./profile.js"

// Drives profileForm.html.  All traffic goes through profileState (profile.js), which
// owns the profile socket; this only renders the summary and sends operations.
// Passwords and emails are hashed with SaltyRNG.id() before they leave the browser,
// exactly as the login and create forms do, so the server only ever compares hashes.
export class ProfileContent {
	#root = null;
	#el = {};
	#passwordless = false;
	#onProfile = null;
	#onDisconnect = null;
	#assigning = {}; // "service@domain" -> display name currently open in the assignment view
	#emailOpen = false; // the change-email form is collapsed behind the Change button

	constructor( rootNode ) {
		this.#root = rootNode;
		const q = ( id )=>rootNode.querySelector( "#" + id );
		this.#el = {
			displayName: q( "displayName" ), saveName: q( "saveName" )
			, account: q( "account" ), created: q( "created" ), emailState: q( "emailState" )
			, sashes: q( "sashes" ), sashSection: q( "sashSection" )
			, services: q( "services" )
			, manage: q( "manage" )
			, passwordSection: q( "passwordSection" )
			, currentPassword: q( "currentPassword" ), newPassword: q( "newPassword" ), newPassword2: q( "newPassword2" ), savePassword: q( "savePassword" )
			, emailSection: q( "emailSection" ), toggleEmail: q( "toggleEmail" )
			, newEmail: q( "newEmail" ), emailPassword: q( "emailPassword" ), saveEmail: q( "saveEmail" )
			, status: q( "status" ), logout: q( "logout" )
			, unifySection: q( "unifySection" ), unifyHint: q( "unifyHint" ), todoLinks: q( "todoLinks" )
			, unifyAccount: q( "unifyAccount" ), unifyName: q( "unifyName" ), unify: q( "unify" )
			, linkedAccounts: q( "linkedAccounts" )
		};
		popups.handleButtonEvents( this.#el.unify, ()=>this.unify() );
		this.#el.unifyName.addEventListener( "keydown", ( evt )=>{ if( evt.key === "Enter" ) this.unify(); } );

		popups.handleButtonEvents( this.#el.saveName, ()=>this.saveName() );
		popups.handleButtonEvents( this.#el.savePassword, ()=>this.savePassword() );
		popups.handleButtonEvents( this.#el.saveEmail, ()=>this.saveEmail() );
		popups.handleButtonEvents( this.#el.toggleEmail, ()=>{
			this.#emailOpen = !this.#emailOpen;
			this.#el.emailSection.style.display = this.#emailOpen ? "" : "none";
			if( this.#emailOpen ) this.#el.newEmail.focus();
		} );
		popups.handleButtonEvents( this.#el.logout, ()=>profileState.logout() );
		this.#el.displayName.addEventListener( "keydown", ( evt )=>{ if( evt.key === "Enter" ) this.saveName(); } );
		this.#el.newPassword2.addEventListener( "keydown", ( evt )=>{ if( evt.key === "Enter" ) this.savePassword(); } );
		this.#el.emailPassword.addEventListener( "keydown", ( evt )=>{ if( evt.key === "Enter" ) this.saveEmail(); } );

		this.#onProfile = profileState.on( "profile", ( data )=>this.render( data ) );
		profileState.on( "notice", ( text )=>this.status( text ) );
		this.#onDisconnect = profileState.on( "disconnect", ()=>this.status( "Disconnected from the profile service.", true ) );
		if( profileState.data ) this.render( profileState.data );
		else this.status( "Loading profile..." );
	}

	status( text, isError ) {
		const s = this.#el.status;
		s.textContent = text || "";
		s.className = "profile-status" + ( text ? ( isError ? " error" : " ok" ) : "" );
	}

	// run an operation, report its outcome, and re-read the profile on success
	async run( msg, okText ) {
		try {
			const r = await profileState.request( msg );
			this.status( "function" === typeof okText ? okText( r ) : okText );
			profileState.refresh();
			return r;
		} catch( err ) { this.status( err.message, true ); return null; }
	}

	render( data ) {
		const el = this.#el;
		// a profile arriving means the service is connected: neither of these is still true
		if( el.status.textContent === "Loading profile..." || el.status.textContent === "Disconnected from the profile service." ) this.status( "" );
		el.displayName.value = data.name || "";
		el.account.textContent = data.guest ? "(guest)" : data.providerMade ? "(none yet)" : ( data.account || "" );
		this.renderUnify( data );
		el.created.textContent = data.created ? new Date( data.created ).toLocaleString() : "";
		el.emailState.textContent = data.guest ? "none" : ( data.hasEmail ? "on file" : "none on file" );
		el.toggleEmail.querySelector( ".buttonInner" ).textContent = data.hasEmail ? "Change" : "Add";
		this.renderProviders( data );
		this.renderApprovals( data );

		el.sashes.textContent = "";
		if( !data.sashes || !data.sashes.length ) {
			const li = document.createElement( "li" );
			li.textContent = "(no sashes yet)";
			el.sashes.appendChild( li );
		} else for( const sash of data.sashes ) {
			const li = document.createElement( "li" );
			const name = document.createElement( "span" );
			name.textContent = sash.name;
			if( sash.master ) name.className = "sash-master";
			li.appendChild( name );
			const badges = document.createElement( "div" );
			badges.className = "sash-badges";
			badges.textContent = sash.badges.length
				? "badges: " + sash.badges.map( badgeLabel ).join( ", " )
				: ( sash.master ? "master sash (all badges)" : "no badges" );
			li.appendChild( badges );
			el.sashes.appendChild( li );
		}

		// one management block per service, however many of its sashes grant management
		const managed = [], seenService = new Set();
		for( const s of ( data.sashes || [] ) ) {
			if( !s.manage || !s.service ) continue;
			const key = s.service.name + "@" + s.service.domain;
			if( seenService.has( key ) ) continue;
			seenService.add( key );
			managed.push( s );
		}
		// embedded in one site's page: that site's details, name and password; the sashes
		// and their management stay on the login server's own profile page
		const only = profileState.opts && profileState.opts.domain;
		this.renderManagement( only ? [] : managed );
		el.sashSection.style.display = only ? "none" : "";

		// guests and remote identities can look but not change anything
		const editable = data.editable && !data.guest;
		this.renderServices( ( data.services || [] ).filter( ( s )=>!only || s.domain === only ), editable );
		el.displayName.disabled = !editable;
		el.saveName.style.display = editable ? "" : "none";
		el.passwordSection.style.display = editable ? "" : "none";
		el.emailSection.style.display = ( editable && this.#emailOpen ) ? "" : "none";
		el.toggleEmail.style.display = editable ? "" : "none";
		// a refresh after a successful change re-renders; leave that result message alone
		if( !data.editable ) this.status( data.error || "This profile is read-only here; edit it on the login server that holds the account." );
		else if( data.guest ) this.status( "Guest login: create an account to keep a profile." );
	}

	// One block per site (domain) that keeps details about this account: an input per field
	// the site's services declared, and one Save.  A block is only rebuilt when the server's
	// copy changed (its rev) or its fields did, so saving something else on the page does
	// not throw away what is being typed here.
	#serviceBlocks = new Map(); // domain -> { signature, section }
	renderServices( services, editable ) {
		const box = this.#el.services;
		const seen = new Set();
		for( const svc of services ) {
			seen.add( svc.domain );
			const signature = JSON.stringify( [ svc.rev, svc.fields, editable ] );
			const old = this.#serviceBlocks.get( svc.domain );
			if( old && old.signature === signature ) continue;
			const section = this.buildService( svc, editable );
			if( old ) box.replaceChild( section, old.section ); else box.appendChild( section );
			this.#serviceBlocks.set( svc.domain, { signature, section } );
		}
		for( const [ domain, block ] of this.#serviceBlocks ) if( !seen.has( domain ) ) {
			block.section.remove();
			this.#serviceBlocks.delete( domain );
		}
	}

	buildService( svc, editable ) {
		const section = document.createElement( "div" );
		section.className = "profile-section service-details";
		const h = document.createElement( "div" );
		h.className = "profile-label service-title";
		h.textContent = "Your details for " + svc.domain;
		section.appendChild( h );

		const readers = []; // field key -> ()=>value, for the fields that can be changed
		const control = ( field, value, canEdit )=>{
			let input;
			if( field.type === "choice" ) {
				input = document.createElement( "select" );
				const blank = document.createElement( "option" );
				blank.value = ""; blank.textContent = "";
				input.appendChild( blank );
				for( const o of ( field.options || [] ) ) {
					const opt = document.createElement( "option" );
					opt.value = o.value; opt.textContent = o.label;
					input.appendChild( opt );
				}
			} else {
				input = document.createElement( "input" );
				input.type = field.type === "phone" ? "tel" : field.type === "email" ? "email" : "text";
				input.autocomplete = field.type === "phone" ? "tel" : field.type === "email" ? "email" : "off";
				input.maxLength = field.max || 200;
				input.className = "loginUsername";
			}
			input.value = value === undefined || value === null ? "" : String( value );
			input.setAttribute( "aria-label", field.label );
			input.disabled = !canEdit;
			if( !canEdit ) input.classList.add( "service-readonly" );
			return input;
		};

		for( const field of svc.fields ) {
			const canEdit = editable && field.editable;
			if( field.type !== "list" ) {
				const row = document.createElement( "div" );
				row.className = "profile-row service-row";
				const label = document.createElement( "span" );
				label.className = "profile-label";
				label.textContent = field.label;
				row.appendChild( label );
				const input = control( field, svc.data[field.key], canEdit );
				row.appendChild( input );
				section.appendChild( row );
				if( canEdit ) readers.push( [ field.key, ()=>input.value ] );
			} else {
				const label = document.createElement( "div" );
				label.className = "profile-label";
				label.textContent = field.label;
				section.appendChild( label );
				const list = document.createElement( "div" );
				list.className = "service-list";
				section.appendChild( list );
				const rows = [];
				const addRow = ( values )=>{
					const row = document.createElement( "div" );
					row.className = "service-list-row";
					const inputs = {};
					for( const sub of field.item ) {
						const input = inputs[sub.key] = control( sub, values && values[sub.key], canEdit );
						if( input.tagName === "INPUT" ) input.placeholder = sub.label;
						else input.firstChild.textContent = "(" + sub.label + ")";
						row.appendChild( input );
					}
					const entry = { row, inputs };
					rows.push( entry );
					if( canEdit ) row.appendChild( makeButton( "Remove", ()=>{
						row.remove();
						rows.splice( rows.indexOf( entry ), 1 );
					} ) );
					list.appendChild( row );
					return entry;
				};
				for( const values of ( svc.data[field.key] instanceof Array ? svc.data[field.key] : [] ) ) addRow( values );
				if( canEdit ) {
					const add = makeButton( "Add " + field.label, ()=>{
						if( rows.length >= ( field.max || 50 ) ) return this.status( field.label + " is full.", true );
						const entry = addRow( null );
						entry.inputs[field.item[0].key].focus();
					} );
					section.appendChild( add );
					readers.push( [ field.key, ()=>rows.map( ( entry )=>{
						const out = {};
						for( const sub of field.item ) out[sub.key] = entry.inputs[sub.key].value;
						return out;
					} ) ] );
				} else if( !rows.length ) {
					const none = document.createElement( "div" );
					none.className = "service-hint";
					none.textContent = "(none)";
					list.appendChild( none );
				}
			}
			if( field.hint ) {
				const hint = document.createElement( "div" );
				hint.className = "service-hint";
				hint.textContent = field.hint;
				section.appendChild( hint );
			}
		}

		if( readers.length ) {
			const row = document.createElement( "div" );
			row.className = "profile-row";
			row.appendChild( makeButton( "Save Details", async ()=>{
				const set = {};
				for( const [ key, read ] of readers ) set[key] = read();
				let stale = false;
				try {
					await profileState.request( { op:"setServiceData", domain:svc.domain, rev:svc.rev, set } );
					this.status( "Details saved for " + svc.domain + "." );
					stale = true; // the rev moved; redraw from the server's copy
				} catch( err ) {
					this.status( err.message, true );
					// refused for what was typed: leave it there to be corrected.  Refused because
					// the site or another tab changed it first: show theirs.
					stale = /changed since/.test( err.message );
				}
				if( stale ) {
					const block = this.#serviceBlocks.get( svc.domain );
					if( block ) block.signature = null; // replaced in place by the next summary
					profileState.refresh();
				}
			} ) );
			section.appendChild( row );
		}
		return section;
	}

	// One block per service this account manages: the badges the service defines, every
	// sash with a checkbox per badge, a row to create a sash, and a row to hand a sash
	// to another account.  Rebuilt on every summary, so it always reflects the server.
	renderManagement( managed ) {
		const box = this.#el.manage;
		box.textContent = "";
		box.style.display = managed.length ? "" : "none";
		for( const entry of managed ) {
			const svc = entry.service;
			const section = document.createElement( "div" );
			section.className = "profile-section manage-service";
			const h = document.createElement( "div" );
			h.className = "profile-label manage-title";
			h.textContent = "Sashes for " + svc.name + "@" + svc.domain;
			section.appendChild( h );

			const badges = entry.serviceBadges || [];
			if( !badges.length ) {
				const none = document.createElement( "div" );
				none.className = "sash-badges";
				none.textContent = "This service defines no badges yet (service.badges.jsox).";
				section.appendChild( none );
			}

			const table = document.createElement( "table" );
			table.className = "sash-table";
			const head = table.insertRow();
			head.insertCell().textContent = "sash";
			for( const b of badges ) {
				const c = head.insertCell();
				c.textContent = b.tag;
				c.title = ( b.name || "" ) + ( b.description ? " - " + b.description : "" );
			}
			head.insertCell().textContent = "";
			for( const sash of ( entry.serviceSashes || [] ) ) {
				const row = table.insertRow();
				const nameCell = row.insertCell();
				nameCell.textContent = sash.name + ( sash.master ? " (master)" : sash.isDefault ? " (default)" : "" );
				const boxes = [];
				for( const b of badges ) {
					const c = row.insertCell();
					const cb = document.createElement( "input" );
					cb.type = "checkbox";
					cb.checked = sash.master || sash.badges.includes( b.tag );
					cb.disabled = !!sash.master;
					cb.dataset.tag = b.tag;
					c.appendChild( cb );
					boxes.push( cb );
				}
				const act = row.insertCell();
				if( !sash.master && badges.length ) {
					const save = button( "Save", ()=>this.run( { op:"setSashBadges", domain:svc.domain, service:svc.name, sash:sash.name
						, badges: boxes.filter( ( cb )=>cb.checked ).map( ( cb )=>cb.dataset.tag ) }
						, "Badges saved for " + sash.name + "." ) );
					act.appendChild( save );
				}
			}
			section.appendChild( table );

			// create
			const createRow = document.createElement( "div" );
			createRow.className = "profile-row";
			const newName = document.createElement( "input" );
			newName.className = "loginUsername";
			newName.placeholder = "new sash name";
			createRow.appendChild( newName );
			createRow.appendChild( button( "Create Sash", ()=>{
				const name = newName.value.trim();
				if( name.length < 2 ) return this.status( "Give the new sash a name.", true );
				this.run( { op:"createSash", domain:svc.domain, service:svc.name, name }, ( r )=>"Created sash " + r.name + "." ).then( ( r )=>{ if( r ) newName.value = ""; } );
			} ) );
			newName.addEventListener( "keydown", ( evt )=>{ if( evt.key === "Enter" ) createRow.lastChild.click(); } );
			section.appendChild( createRow );

			// assign: look one user up, then move this service's sashes on or off them
			const lookupRow = document.createElement( "div" );
			lookupRow.className = "profile-row";
			const who = document.createElement( "input" );
			who.className = "loginUsername";
			who.placeholder = "display name to manage";
			lookupRow.appendChild( who );
			const assignBox = document.createElement( "div" );
			assignBox.className = "assign-box";
			const load = ()=>{
				const account = who.value.trim();
				if( !account ) return this.status( "Enter the display name of the user to manage.", true );
				this.loadAssignment( assignBox, svc, entry.serviceSashes || [], account );
			};
			who.addEventListener( "keydown", ( evt )=>{ if( evt.key === "Enter" ) load(); } );
			lookupRow.appendChild( button( "Load User", load ) );
			section.appendChild( lookupRow );
			section.appendChild( assignBox );
			// every summary rebuilds this block; keep the user that was being managed open
			const remembered = this.#assigning[svc.name + "@" + svc.domain];
			if( remembered ) { who.value = remembered; load(); }

			box.appendChild( section );
		}

		function button( text, cb ) {
			const b = document.createElement( "button" );
			b.className = "button";
			const inner = document.createElement( "span" );
			inner.className = "buttonInner";
			inner.textContent = text;
			b.appendChild( inner );
			popups.handleButtonEvents( b, cb );
			return b;
		}
	}

	// Two lists for one user: the service's sashes they wear, and the ones they don't,
	// with buttons to move a selected sash across.  Each move is one server operation
	// and the lists are re-read afterwards, so they always show the server's state.
	async loadAssignment( box, svc, serviceSashes, account ) {
		box.textContent = "loading " + account + "...";
		let r;
		try {
			r = await profileState.request( { op:"getUserSashes", domain:svc.domain, service:svc.name, account } );
		} catch( err ) { box.textContent = ""; return this.status( err.message, true ); }
		box.textContent = "";
		this.#assigning[svc.name + "@" + svc.domain] = r.name;
		const title = document.createElement( "div" );
		title.className = "profile-label";
		title.textContent = r.name + ( r.guest ? " (guest)" : "" ) + " wears:";
		box.appendChild( title );

		const worn = new Set( r.sashes );
		const has = serviceSashes.filter( s=>worn.has( s.name ) );
		const not = serviceSashes.filter( s=>!worn.has( s.name ) );
		const list = ( items, emptyText )=>{
			const sel = document.createElement( "select" );
			sel.size = Math.max( 3, Math.min( 8, items.length ) );
			sel.className = "assign-list";
			for( const s of items ) {
				const opt = document.createElement( "option" );
				opt.value = s.name;
				opt.textContent = s.name + ( s.master ? " (master)" : s.isDefault ? " (default)" : "" );
				sel.appendChild( opt );
			}
			if( !items.length ) {
				const opt = document.createElement( "option" );
				opt.disabled = true;
				opt.textContent = emptyText;
				sel.appendChild( opt );
			}
			return sel;
		};
		const hasList = list( has, "(none)" );
		const notList = list( not, "(all assigned)" );
		// run() refreshes the profile on success; that rebuilds the management block and
		// re-opens this user (see #assigning), so the lists come back from the server.
		const move = ( from, op, verb )=>{
			const sashName = from.value;
			if( !sashName ) return this.status( "Select a sash to " + verb + ".", true );
			this.run( { op, domain:svc.domain, service:svc.name, sash:sashName, account:r.name }
				, ( rr )=>sashName + ( op === "grantSash" ? ( rr.already ? " was already on " : " given to " ) : ( rr.removed ? " taken from " : " was not on " ) ) + rr.name + "." );
		};
		const arrows = document.createElement( "div" );
		arrows.className = "assign-arrows";
		arrows.appendChild( makeButton( "◀ give", ()=>move( notList, "grantSash", "give" ) ) );
		arrows.appendChild( makeButton( "take ▶", ()=>move( hasList, "revokeSash", "take" ) ) );
		const row = document.createElement( "div" );
		row.className = "assign-row";
		const col = ( label, sel )=>{
			const c = document.createElement( "div" );
			const l = document.createElement( "div" );
			l.className = "sash-badges";
			l.textContent = label;
			c.appendChild( l );
			c.appendChild( sel );
			return c;
		};
		row.appendChild( col( "wearing", hasList ) );
		row.appendChild( arrows );
		row.appendChild( col( "available", notList ) );
		box.appendChild( row );
		hasList.addEventListener( "dblclick", ()=>move( hasList, "revokeSash", "take" ) );
		notList.addEventListener( "dblclick", ()=>move( notList, "grantSash", "give" ) );
	}

	async saveName() {
		const name = this.#el.displayName.value.trim();
		if( name.length < 3 ) return this.status( "Display name must be at least 3 characters.", true );
		await this.run( { op:"setName", name }, ( r )=>"Display name saved as " + r.name + "." );
	}

	// the sign-ins this server offers: add one to the account, or take it off
	// registrations this account may let in: a new domain, service, or instance of one
	renderApprovals( data ) {
		const q = ( id )=>this.#root.querySelector( "#" + id );
		const list = data.approvals || [];
		q( "approvalSection" ).style.display = list.length ? "" : "none";
		const box = q( "approvals" );
		box.textContent = "";
		const what = { domain:"New domain", service:"New service", instance:"New instance" };
		for( const a of list ) {
			const row = document.createElement( "div" );
			row.className = "profile-row";
			const text = document.createElement( "span" );
			text.textContent = ( what[a.kind] || a.kind ) + ": " + a.service + "@" + a.domain + " (" + a.org + ")"
				+ ( a.address ? " from " + a.address : "" );
			if( a.description ) text.title = a.description;
			row.appendChild( text );
			for( const [ op, label, done ] of [ [ "approve", "Approve", "Approved." ], [ "deny", "Refuse", "Refused." ] ] ) {
				const button = document.createElement( "button" );
				button.className = "button";
				const inner = document.createElement( "span" );
				inner.className = "buttonInner";
				inner.textContent = label;
				button.appendChild( inner );
				popups.handleButtonEvents( button, ()=>this.run( { op, request:a.id }, done ) );
				row.appendChild( button );
			}
			box.appendChild( row );
		}
	}

	renderProviders( data ) {
		const q = ( id )=>this.#root.querySelector( "#" + id );
		const list = data.providers || [];
		q( "providerSection" ).style.display = list.length ? "" : "none";
		// an account a provider made has no password yet: the first one needs no "current"
		this.#passwordless = !!data.passwordless;
		q( "currentPasswordRow" ).style.display = data.passwordless ? "none" : "";
		q( "passwordTitle" ).textContent = data.passwordless ? "Set a password" : "Change password";
		const box = q( "providers" );
		box.textContent = "";
		for( const p of list ) {
			const row = document.createElement( "div" );
			row.className = "profile-row";
			const name = document.createElement( "span" );
			name.className = "profile-label";
			if( p.icon ) {
				const icon = document.createElement( "img" );
				icon.src = p.icon;
				icon.alt = "";
				icon.style.cssText = "width:1.2em;height:1.2em;vertical-align:middle;margin-right:0.4em";
				name.appendChild( icon );
			}
			name.appendChild( document.createTextNode( p.label ) );
			const state = document.createElement( "span" );
			state.textContent = p.linked ? ( p.as || "added" ) : "not added";
			const button = document.createElement( "button" );
			button.className = "button";
			const inner = document.createElement( "span" );
			inner.className = "buttonInner";
			inner.textContent = p.linked ? "Remove" : "Add";
			button.appendChild( inner );
			popups.handleButtonEvents( button, ()=>p.linked
				? this.run( { op:"unlinkProvider", provider:p.id }, p.label + " sign-in removed." )
				: this.addProvider( p ) );
			row.append( name, state, button );
			box.appendChild( row );
		}
	}

	// an account a provider sign-in made: the sign-ins waiting to be linked, and the names that link them
	renderUnify( data ) {
		const el = this.#el;
		const linked = data.linked || [], todo = data.todo || [];
		el.linkedAccounts.textContent = linked.length ? ( "Includes the accounts: " + linked.map( ( a )=>a.name ).join( ", " ) ) : "";
		el.unifySection.style.display = data.providerMade ? "" : "none";
		if( !data.providerMade ) return;
		el.unifyHint.textContent = todo.length
			? "To finish linking, give this account a name of its own. Each sign-in below then opens it."
			: "This account opens with one sign-in. Give it a name of its own and it can hold the others too.";
		if( !el.unifyName.value ) el.unifyName.value = data.name || "";
		el.todoLinks.textContent = "";
		for( const t of todo ) {
			const row = document.createElement( "div" );
			row.className = "profile-row";
			const name = document.createElement( "span" );
			name.className = "profile-label";
			name.textContent = t.label;
			const state = document.createElement( "span" );
			state.textContent = ( t.as ? t.as + ": " : "" ) + "waiting";
			const button = document.createElement( "button" );
			button.className = "button";
			const inner = document.createElement( "span" );
			inner.className = "buttonInner";
			inner.textContent = "Forget";
			button.appendChild( inner );
			popups.handleButtonEvents( button, ()=>this.run( { op:"dropLink", provider:t.provider }, t.label + " will not be linked." ) );
			row.append( name, state, button );
			el.todoLinks.appendChild( row );
		}
	}

	async unify() {
		const el = this.#el;
		const account = el.unifyAccount.value.trim(), name = el.unifyName.value.trim();
		if( account.length < 3 ) return this.status( "Choose an account name of at least 3 characters.", true );
		if( name.length < 3 ) return this.status( "Choose a display name of at least 3 characters.", true );
		const r = await this.run( { op:"unify", account, name }, ( r )=>"Account \"" + r.account + "\" created"
			+ ( r.linked && r.linked.length ? "; linked " + r.linked.join( ", " ) : "" )
			+ ( r.failed && r.failed.length ? "; could not link " + r.failed.join( ", " ) : "" ) + "." );
		if( r ) el.unifyAccount.value = "";
	}

	// called straight from the click, so the browser lets the sign-in window open
	async addProvider( p ) {
		const popup = window.open( "about:blank", "udbSignIn", "popup,width=520,height=700" );
		if( !popup ) return this.status( "Please allow pop-ups for this page to add a sign-in.", true );
		try {
			const start = await profileState.request( { op:"providerStart", provider:p.id } );
			const code = await new Promise( ( res, rej )=>{
				const finish = ( err, code )=>{
					window.removeEventListener( "message", heard );
					clearInterval( watch );
					if( err ) rej( new Error( err ) ); else res( code );
				};
				const heard = ( evt )=>{
					const d = evt.data;
					if( evt.origin !== start.origin || !d || d.op !== "udb-provider" || d.state !== start.state ) return;
					if( d.code ) finish( null, d.code ); else finish( d.error || "Sign-in was not completed." );
				};
				window.addEventListener( "message", heard );
				const watch = setInterval( ()=>{ if( popup.closed ) setTimeout( ()=>finish( "Sign-in window closed." ), 800 ); }, 500 );
				popup.location = start.url;
			} );
			try {
				await profileState.request( { op:"providerFinish", code } );
				this.status( p.label + " sign-in added." );
				profileState.refresh();
			} catch( err ) {
				// this account has no name of its own yet: the sign-in is kept, to link when it has one
				if( err.reply && err.reply.needAccount ) {
					profileState.refresh();
					this.status( p.label + " is waiting to be linked: choose an account name below to finish." );
					this.#el.unifyAccount.focus();
					return;
				}
				// that sign-in already has an account of its own: offer to make the two one
				if( !err.reply || !err.reply.merge ) throw err;
				try { popup.close(); } catch( e ) {}
				const other = err.reply.other;
				if( !window.confirm( "That " + p.label + " sign-in already opens another account (" + other + ").\n\n"
					+ "Merge it into this one? Its sign-ins, permissions and what sites keep for it move here, and \"" + other + "\" stops being a separate account. This cannot be undone." ) )
					return this.status( "Not merged; " + p.label + " still opens the other account." );
				await this.run( { op:"mergeAccount" }, "Accounts merged; " + p.label + " now opens this account." );
			}
		} catch( err ) { this.status( err.message, true ); }
		finally { try { popup.close(); } catch( e ) {} }
	}

	async savePassword() {
		const el = this.#el;
		if( !this.#passwordless && !el.currentPassword.value ) return this.status( "Enter your current password.", true );
		if( !el.newPassword.value ) return this.status( "Enter a new password.", true );
		if( el.newPassword.value !== el.newPassword2.value ) return this.status( "New passwords do not match.", true );
		try {
			await profileState.request( { op:"setPassword"
				, current: SaltyRNG.id( el.currentPassword.value )
				, password: SaltyRNG.id( el.newPassword.value ) } );
			profileState.refresh();
			el.currentPassword.value = el.newPassword.value = el.newPassword2.value = "";
			this.status( "Password changed." );
		} catch( err ) { this.status( err.message, true ); }
	}

	async saveEmail() {
		const el = this.#el;
		if( !el.newEmail.value ) return this.status( "Enter an email address.", true );
		if( !el.emailPassword.value ) return this.status( "Enter your password to change the email.", true );
		const r = await this.run( { op:"setEmail"
			, email: SaltyRNG.id( el.newEmail.value )
			, current: SaltyRNG.id( el.emailPassword.value ) }, "Recovery email updated." );
		if( r ) {
			el.newEmail.value = el.emailPassword.value = "";
			this.#emailOpen = false; // done; the row's Change button reopens it
		}
	}
}

function makeButton( text, cb ) {
	const b = document.createElement( "button" );
	b.className = "button";
	const inner = document.createElement( "span" );
	inner.className = "buttonInner";
	inner.textContent = text;
	b.appendChild( inner );
	popups.handleButtonEvents( b, cb );
	return b;
}

function badgeLabel( b ) {
	return ( b.name && b.name !== b.tag ) ? b.name + " [" + b.tag + "]" : b.tag;
}
