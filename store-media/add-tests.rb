# Adds the picture-taking UI test target to a scratch copy of the Xcode project.
require 'xcodeproj'
project = Xcodeproj::Project.open('ios/LocalPDF.xcodeproj')
target = project.new_target(:ui_test_bundle, 'StoreMedia', :ios, '17.0')
group = project.main_group.new_group('StoreMedia', File.expand_path('store-media'))
target.add_file_references([group.new_file(File.expand_path('store-media/StoreMedia.swift'))])
target.add_dependency(project.targets.find { |t| t.name == 'LocalPDF' })
target.build_configurations.each do |c|
  c.build_settings.merge!(
    'PRODUCT_BUNDLE_IDENTIFIER' => 'com.megabyte0x.localpdf.storemedia', 'SWIFT_VERSION' => '5.0',
    'GENERATE_INFOPLIST_FILE' => 'YES', 'TEST_TARGET_NAME' => 'LocalPDF',
    'TARGETED_DEVICE_FAMILY' => '1,2', 'CODE_SIGNING_ALLOWED' => 'NO', 'PRODUCT_NAME' => 'StoreMedia'
  )
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(project.targets.find { |t| t.name == 'LocalPDF' })
scheme.add_test_target(target)
scheme.save_as(project.path, 'StoreMedia', true)
