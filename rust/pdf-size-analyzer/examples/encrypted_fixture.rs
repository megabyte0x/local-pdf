use std::{collections::BTreeMap, env, fs, sync::Arc};

use lopdf::encryption::crypt_filters::{Aes128CryptFilter, CryptFilter};
use lopdf::{
    Dictionary, Document, EncryptionState, EncryptionVersion, Object, ObjectId, Permissions, Stream,
};

const FIXTURE_ID_BYTES: usize = 16;
const IMAGE_STREAM_BYTES: usize = 768;
const FONT_STREAM_BYTES: usize = 1536;
const METADATA_STREAM_BYTES: usize = 1024;
const OTHER_STREAM_BYTES: usize = 2048;
const PAGE_WIDTH_PT: i64 = 300;
const PAGE_HEIGHT_PT: i64 = 400;
const RC4_KEY_LENGTH_BITS: usize = 128;
const FIXTURE_STREAM_OBJECT_COUNT: usize = 6;
const FIXTURE_TOTAL_OBJECT_COUNT: usize = 9;
const FIXTURE_OWNER_PASSWORD: &str = "fixture-owner";
const FIXTURE_USER_PASSWORD: &str = "fixture-user";

const _: () = {
    assert!(FIXTURE_ID_BYTES == 16);
    assert!(FIXTURE_STREAM_OBJECT_COUNT < FIXTURE_TOTAL_OBJECT_COUNT);
    assert!(RC4_KEY_LENGTH_BITS == 128);
};

#[derive(Clone, Copy, PartialEq, Eq)]
enum FixtureMode {
    Rc4EmptyPassword,
    Rc4PasswordRequired,
    Aes128EmptyPassword,
}

impl FixtureMode {
    fn from_arg(raw_mode: &str) -> Self {
        match raw_mode {
            "password-required" => Self::Rc4PasswordRequired,
            "aes-empty" => Self::Aes128EmptyPassword,
            _ => Self::Rc4EmptyPassword,
        }
    }

    fn pdf_version(self) -> &'static str {
        match self {
            Self::Aes128EmptyPassword => "1.5",
            Self::Rc4EmptyPassword | Self::Rc4PasswordRequired => "1.4",
        }
    }
}

struct FixtureObjectIds {
    catalog: ObjectId,
    pages: ObjectId,
    page: ObjectId,
    content: ObjectId,
    image: ObjectId,
    font_stream: ObjectId,
    font_dictionary: ObjectId,
    metadata: ObjectId,
    other: ObjectId,
}

fn allocate_object_ids(document: &mut Document) -> FixtureObjectIds {
    assert!(document.objects.is_empty());
    let ids = FixtureObjectIds {
        catalog: document.new_object_id(),
        pages: document.new_object_id(),
        page: document.new_object_id(),
        content: document.new_object_id(),
        image: document.new_object_id(),
        font_stream: document.new_object_id(),
        font_dictionary: document.new_object_id(),
        metadata: document.new_object_id(),
        other: document.new_object_id(),
    };
    assert!(ids.catalog.0 == 1);
    assert!(ids.other.0 == FIXTURE_TOTAL_OBJECT_COUNT as u32);
    ids
}

fn populate_fixture_streams(document: &mut Document, ids: &FixtureObjectIds) {
    assert!(document.objects.is_empty());

    document.objects.insert(
        ids.content,
        Object::Stream(Stream::new(Dictionary::new(), b"q Q /P Do".to_vec())),
    );
    let mut image = Dictionary::new();
    image.set("Type", Object::Name(b"XObject".to_vec()));
    image.set("Subtype", Object::Name(b"Image".to_vec()));
    document.objects.insert(
        ids.image,
        Object::Stream(Stream::new(image, vec![0x49; IMAGE_STREAM_BYTES])),
    );
    document.objects.insert(
        ids.font_stream,
        Object::Stream(Stream::new(
            Dictionary::new(),
            vec![0x46; FONT_STREAM_BYTES],
        )),
    );
    let mut font_dictionary = Dictionary::new();
    font_dictionary.set("FontFile2", Object::Reference(ids.font_stream));
    document
        .objects
        .insert(ids.font_dictionary, Object::Dictionary(font_dictionary));

    let mut metadata = Dictionary::new();
    metadata.set("Type", Object::Name(b"Metadata".to_vec()));
    document.objects.insert(
        ids.metadata,
        Object::Stream(Stream::new(metadata, vec![0x4d; METADATA_STREAM_BYTES])),
    );
    document.objects.insert(
        ids.other,
        Object::Stream(Stream::new(
            Dictionary::new(),
            vec![0x4f; OTHER_STREAM_BYTES],
        )),
    );

    assert!(document.objects.len() == FIXTURE_STREAM_OBJECT_COUNT);
}

fn populate_fixture_structure(document: &mut Document, ids: &FixtureObjectIds) {
    assert!(document.objects.len() == FIXTURE_STREAM_OBJECT_COUNT);

    document.trailer.set(
        "ID",
        Object::Array(vec![
            Object::string_literal(vec![1; FIXTURE_ID_BYTES]),
            Object::string_literal(vec![2; FIXTURE_ID_BYTES]),
        ]),
    );

    let mut page = Dictionary::new();
    page.set("Type", Object::Name(b"Page".to_vec()));
    page.set("Parent", ids.pages);
    page.set(
        "MediaBox",
        vec![
            0.into(),
            0.into(),
            PAGE_WIDTH_PT.into(),
            PAGE_HEIGHT_PT.into(),
        ],
    );
    page.set("Contents", ids.content);
    document.objects.insert(ids.page, Object::Dictionary(page));

    let mut pages = Dictionary::new();
    pages.set("Type", Object::Name(b"Pages".to_vec()));
    pages.set("Kids", vec![ids.page.into()]);
    pages.set("Count", 1);
    document
        .objects
        .insert(ids.pages, Object::Dictionary(pages));

    let mut catalog = Dictionary::new();
    catalog.set("Type", Object::Name(b"Catalog".to_vec()));
    catalog.set("Pages", ids.pages);
    catalog.set("Metadata", ids.metadata);
    catalog.set("FixtureImage", ids.image);
    catalog.set("FixtureFont", ids.font_dictionary);
    catalog.set("FixtureOther", ids.other);
    document
        .objects
        .insert(ids.catalog, Object::Dictionary(catalog));
    document.trailer.set("Root", ids.catalog);

    assert!(document.objects.len() == FIXTURE_TOTAL_OBJECT_COUNT);
    assert!(document.trailer.has(b"ID"));
    assert!(document.trailer.has(b"Root"));
}

fn build_fixture_document(mode: FixtureMode) -> Document {
    let version = mode.pdf_version();
    let mut document = Document::with_version(version);
    let ids = allocate_object_ids(&mut document);
    populate_fixture_streams(&mut document, &ids);
    populate_fixture_structure(&mut document, &ids);

    assert!(document.version == version);
    assert!(document.objects.len() == FIXTURE_TOTAL_OBJECT_COUNT);
    document
}

fn encrypt_fixture_document(
    document: &mut Document,
    mode: FixtureMode,
) -> Result<(), Box<dyn std::error::Error>> {
    assert!(document.objects.len() == FIXTURE_TOTAL_OBJECT_COUNT);
    assert!(!document.is_encrypted());

    let encryption_version = match mode {
        FixtureMode::Rc4PasswordRequired => EncryptionVersion::V2 {
            document,
            owner_password: FIXTURE_OWNER_PASSWORD,
            user_password: FIXTURE_USER_PASSWORD,
            key_length: RC4_KEY_LENGTH_BITS,
            permissions: Permissions::all(),
        },
        FixtureMode::Aes128EmptyPassword => EncryptionVersion::V4 {
            document,
            encrypt_metadata: true,
            crypt_filters: BTreeMap::from([(
                b"StdCF".to_vec(),
                Arc::new(Aes128CryptFilter) as Arc<dyn CryptFilter>,
            )]),
            stream_filter: b"StdCF".to_vec(),
            string_filter: b"StdCF".to_vec(),
            owner_password: FIXTURE_OWNER_PASSWORD,
            user_password: "",
            permissions: Permissions::all(),
        },
        FixtureMode::Rc4EmptyPassword => EncryptionVersion::V2 {
            document,
            owner_password: FIXTURE_OWNER_PASSWORD,
            user_password: "",
            key_length: RC4_KEY_LENGTH_BITS,
            permissions: Permissions::all(),
        },
    };
    let encryption = EncryptionState::try_from(encryption_version)?;
    document.encrypt(&encryption)?;
    assert!(document.is_encrypted());
    assert!(document.trailer.has(b"Encrypt"));
    Ok(())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let output = env::args().nth(1).ok_or("expected output PDF path")?;
    let raw_mode = env::args().nth(2).unwrap_or_default();
    let mode = FixtureMode::from_arg(&raw_mode);

    let mut document = build_fixture_document(mode);
    encrypt_fixture_document(&mut document, mode)?;

    let mut bytes = Vec::new();
    document.save_to(&mut bytes)?;
    assert!(!bytes.is_empty());
    assert!(bytes.starts_with(b"%PDF-"));

    fs::write(output, bytes)?;
    Ok(())
}
