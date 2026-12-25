use keyring::Entry;

const SERVICE_NAME: &str = "headless-cinema-studio";

pub fn save_secret(service_key: &str, secret: &str) -> Result<(), String> {
    let entry = Entry::new(SERVICE_NAME, service_key).map_err(|e| e.to_string())?;
    entry.set_password(secret).map_err(|e| e.to_string())
}

pub fn load_secret(service_key: &str) -> Result<Option<String>, String> {
    let entry = Entry::new(SERVICE_NAME, service_key).map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(val) => Ok(Some(val)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

pub fn delete_secret(service_key: &str) -> Result<(), String> {
    let entry = Entry::new(SERVICE_NAME, service_key).map_err(|e| e.to_string())?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}
