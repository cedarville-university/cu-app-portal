import React from "react";

export function ImportFeatureFields() {
  const [login, setLogin] = React.useState("true");
  const [database, setDatabase] = React.useState("none");
  const [confirmed, setConfirmed] = React.useState(false);
  return (
    <fieldset className="form-stack">
      <legend>Database and login</legend>
      <div className="form-group">
        <label className="form-label" htmlFor="databaseProvider">Add a database</label>
        <select id="databaseProvider" name="databaseProvider" className="form-control" value={database} onChange={e => setDatabase(e.target.value)}>
          <option value="none">No new database</option>
          <option value="postgresql">Add a PostgreSQL database</option>
        </select>
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor="entraLogin">Require Cedarville login</label>
        <select id="entraLogin" name="entraLogin" className="form-control" value={login} onChange={e => { setLogin(e.target.value); setConfirmed(false); }}>
          <option value="true">Yes — sign in with Cedarville</option>
          <option value="false">No — openly public access</option>
        </select>
      </div>
      {login === "false" && (
        <label>
          <input type="checkbox" name="publicAcknowledgement" value="true" required
            checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
          {" "}I understand that anyone with the address can use this public app.
        </label>
      )}
      <p className="form-help">
        CU Launch supplies the selected services during publishing setup. Use the
        Codex instructions on the next steps to connect your app to them and test
        it before publishing. Existing data is not copied automatically. Static
        sites need a server added by Codex to use either service.
      </p>
    </fieldset>
  );
}
