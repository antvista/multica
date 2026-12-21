-- name: LockSquadConstructionRequest :exec
SELECT pg_advisory_xact_lock(hashtextextended(sqlc.arg('request_key')::text, 0));

-- name: GetSquadConstructionReceipt :one
SELECT * FROM squad_construction_receipt
WHERE workspace_id=$1 AND actor_id=$2 AND client_request_id=$3;

-- name: CreateSquadConstructionReceipt :exec
INSERT INTO squad_construction_receipt
(workspace_id, actor_id, client_request_id, payload_digest, scope_kind, scope_id, squad_id, agent_ids)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8);

-- name: LockSquadConstructionScope :one
SELECT * FROM squad WHERE id=$1 AND workspace_id=$2 FOR SHARE;

-- name: LockSquadConstructionRuntime :one
SELECT * FROM agent_runtime WHERE id=$1 AND workspace_id=$2 FOR SHARE;

-- name: LockSquadConstructionSkill :one
SELECT * FROM skill WHERE id=$1 AND workspace_id=$2 FOR SHARE;

-- name: DeleteSquadConstructionReceiptsByActor :exec
DELETE FROM squad_construction_receipt WHERE actor_id=$1;
