use std::{env, fs};

use lopdf::{
    Dictionary, Document, EncryptionState, EncryptionVersion, Object, Permissions, Stream,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let output = env::args().nth(1).ok_or("expected output PDF path")?;
    let mut document = Document::with_version("1.4");
    let catalog_id = document.new_object_id();
    let pages_id = document.new_object_id();
    let page_id = document.new_object_id();
    let content_id = document.new_object_id();
    let image_id = document.new_object_id();
    let font_stream_id = document.new_object_id();
    let font_dictionary_id = document.new_object_id();
    let metadata_id = document.new_object_id();
    let other_id = document.new_object_id();

    document.trailer.set(
        "ID",
        Object::Array(vec![
            Object::string_literal(vec![1; 16]),
            Object::string_literal(vec![2; 16]),
        ]),
    );
    document.objects.insert(
        content_id,
        Object::Stream(Stream::new(Dictionary::new(), b"q Q /P Do".to_vec())),
    );
    let mut image = Dictionary::new();
    image.set("Type", Object::Name(b"XObject".to_vec()));
    image.set("Subtype", Object::Name(b"Image".to_vec()));
    document.objects.insert(
        image_id,
        Object::Stream(Stream::new(image, vec![0x49; 768])),
    );
    document.objects.insert(
        font_stream_id,
        Object::Stream(Stream::new(Dictionary::new(), vec![0x46; 1536])),
    );
    let mut font_dictionary = Dictionary::new();
    font_dictionary.set("FontFile2", Object::Reference(font_stream_id));
    document
        .objects
        .insert(font_dictionary_id, Object::Dictionary(font_dictionary));
    let mut metadata = Dictionary::new();
    metadata.set("Type", Object::Name(b"Metadata".to_vec()));
    document.objects.insert(
        metadata_id,
        Object::Stream(Stream::new(metadata, vec![0x4d; 1024])),
    );
    document.objects.insert(
        other_id,
        Object::Stream(Stream::new(Dictionary::new(), vec![0x4f; 2048])),
    );

    let mut page = Dictionary::new();
    page.set("Type", Object::Name(b"Page".to_vec()));
    page.set("Parent", pages_id);
    page.set("MediaBox", vec![0.into(), 0.into(), 300.into(), 400.into()]);
    page.set("Contents", content_id);
    document.objects.insert(page_id, Object::Dictionary(page));
    let mut pages = Dictionary::new();
    pages.set("Type", Object::Name(b"Pages".to_vec()));
    pages.set("Kids", vec![page_id.into()]);
    pages.set("Count", 1);
    document.objects.insert(pages_id, Object::Dictionary(pages));
    let mut catalog = Dictionary::new();
    catalog.set("Type", Object::Name(b"Catalog".to_vec()));
    catalog.set("Pages", pages_id);
    catalog.set("Metadata", metadata_id);
    catalog.set("FixtureImage", image_id);
    catalog.set("FixtureFont", font_dictionary_id);
    catalog.set("FixtureOther", other_id);
    document
        .objects
        .insert(catalog_id, Object::Dictionary(catalog));
    document.trailer.set("Root", catalog_id);

    let encryption = EncryptionState::try_from(EncryptionVersion::V2 {
        document: &document,
        owner_password: "fixture-owner",
        user_password: "",
        key_length: 128,
        permissions: Permissions::all(),
    })?;
    document.encrypt(&encryption)?;

    let mut bytes = Vec::new();
    document.save_to(&mut bytes)?;
    fs::write(output, bytes)?;
    Ok(())
}
