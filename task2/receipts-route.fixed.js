// Fixed version of the route added in v2.14.0.
//
// What changed:
// - No BEGIN/COMMIT: a single SELECT does not need a transaction.
// - pool.query() instead of pool.connect(): the pool takes a connection,
//   runs the query and releases it itself, on success and on error.
//   There is no code path left that can forget to release.
// - renderPdf() runs after the connection is already back in the pool,
//   so slow or failing PDF rendering cannot hold a database connection.
// - try/catch: errors go to the Express error handler instead of becoming
//   unhandled promise rejections.
router.get("/receipts/:id/pdf", requireAuth, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      "SELECT * FROM receipts WHERE id = $1 AND user_id = $2",
      [req.params.id, req.user.id]
    );
    if (!rows.length) return res.status(404).end();

    const pdf = await renderPdf(rows[0]);
    res.type("application/pdf").send(pdf);
  } catch (err) {
    next(err);
  }
});

// For routes that really do need a transaction, the safe shape is:
//
//   const client = await pool.connect();
//   try {
//     await client.query("BEGIN");
//     ...queries only, no slow non-database work...
//     await client.query("COMMIT");
//   } catch (err) {
//     await client.query("ROLLBACK");
//     throw err;
//   } finally {
//     client.release();   // always runs: success, error or early return
//   }
