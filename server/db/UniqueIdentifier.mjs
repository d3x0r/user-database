import {sack} from "sack.vfs"
import {debug} from "../debug.mjs"
import {l,StoredObject} from "../userDb.mjs"

export class UniqueIdentifier extends StoredObject {
	key = null;
	created = new sack.JSOX.DateNS();
	constructor() {
		super(l.storage);
	}
	store( ) {
		super.store();
		debug( "??? Store of identifier was called");
	}
}
