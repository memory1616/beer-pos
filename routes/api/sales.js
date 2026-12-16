'use strict';
const express = require('express');
const router = express.Router();
const create = require('./sale-handlers/create');
const kegs = require('./sale-handlers/kegs');
const reads = require('./sale-handlers/reads');
const returns = require('./sale-handlers/returns');
const update = require('./sale-handlers/update');

create.register_post_(router);
kegs.register_post_update_kegs(router);
reads.register_get_(router);
reads.register_get_walkin_kegs(router);
reads.register_get_walkin_kegs_summary(router);
reads.register_get_export(router);
reads.register_get_id(router);
returns.register_post_replacement(router);
returns.register_post_id_return(router);
returns.register_post_id_return_items(router);
returns.register_delete_id(router);
reads.register_get_archived_list(router);
returns.register_post_id_restore(router);
update.register_put_id(router);
returns.register_post_id_restore_inventory(router);
update.register_patch_id_payment_status(router);
kegs.register_post_saleId_collect_kegs(router);
kegs.register_post_sync_volume(router);

module.exports = router;
