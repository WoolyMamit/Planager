# Made test/fixtures/canvas.ics, the way Canvas writes a calendar feed: the lines below follow
# CalendarEvent::IcalEvent#to_ics in instructure/canvas-lms, with the same library.
# Every course and assignment in it is made up. To make it again:
#   gem install icalendar -v 2.12.2 && ruby test/fixtures/make-canvas.rb > test/fixtures/canvas.ics
require 'icalendar'
HOST = 'school.instructure.com'
def item(kind, id, title, code, course, start, all_day: nil, ends: nil, description: nil, override: nil, parent: nil, place: nil, updated: Time.utc(2027, 1, 12, 15, 4, 5))
  e = Icalendar::Event.new
  e.ip_class = 'PUBLIC'
  e.dtstart = Icalendar::Values::DateTime.new(start.utc, 'tzid' => 'UTC')
  e.dtend = Icalendar::Values::DateTime.new((ends || start).utc, 'tzid' => 'UTC')
  if all_day
    e.dtstart = Icalendar::Values::Date.new(all_day)
    e.dtstart.ical_params = { 'VALUE' => ['DATE'] }
    e.dtend = nil
  end
  e.summary = title
  if description
    e.description = description.gsub(/<br>|<\/p>/, "\n").gsub(/<[^>]+>/, '').strip
    e.x_alt_desc = Icalendar::Values::Text.new(description, { 'FMTTYPE' => 'text/html' })
  end
  e.location = place
  e.dtstamp = Icalendar::Values::DateTime.new(updated, 'tzid' => 'UTC')
  tag = kind == 'sub_assignment' ? "assignment_#{parent}" : "#{kind}_#{id}"
  e.url = "https://#{HOST}/calendar?include_contexts=course_#{course}&month=#{start.strftime('%m')}&year=#{start.strftime('%Y')}##{tag}"
  e.uid = "event-#{kind.tr('_', '-')}-#{id}"
  e.sequence = 0
  if override
    e.uid = "event-assignment-override-#{override[0]}"
    e.summary = "#{title} (#{override[1]})"
  end
  e.summary += " [#{code}]" if code
  e
end
cal = Icalendar::Calendar.new
cal.append_custom_property('METHOD', 'PUBLISH')
cal.append_custom_property('X-WR-CALNAME', 'Sam Example Calendar (Canvas)')
cal.append_custom_property('X-WR-CALDESC', 'Calendar events for the user, Sam Example')
math, chem, hist = ['MATH-221-001', 101], ['CHEM 101 LAB 003', 102], ['2027SP HIST210-02', 103]
[
  item('assignment', 5001, 'Problem Set 1', *math, Time.utc(2027, 1, 10, 4, 59), all_day: Date.new(2027, 1, 9), description: '<p>Section 1.1, odd ones.</p>'),
  item('assignment', 5002, 'Problem Set 2', *math, Time.utc(2027, 1, 23, 4, 59), all_day: Date.new(2027, 1, 22), description: '<p>Section 1.2, exercises 3, 7 and 11; show your work.</p><p>Hand in one PDF.<br>Late work loses 10% a day.</p>'),
  item('assignment', 5003, 'Read [Chapter 3] before class', *math, Time.utc(2027, 1, 25, 15, 0)),
  item('assignment', 6001, 'Lab 1: Density, "significant" figures & error — é', *chem, Time.utc(2027, 1, 28, 19, 30), description: '<p>' + 'Measure the density of the unknown metal and estimate the error of every reading you take. ' * 6 + '</p>'),
  item('assignment', 6002, 'Midnight quiz', *chem, Time.utc(2027, 2, 2, 5, 0)),
  item('assignment', 7001, 'Essay 1', *hist, Time.utc(2027, 2, 6, 4, 59), all_day: Date.new(2027, 2, 5), override: [88, '1 student'], description: '<p>Two pages.</p>'),
  item('assignment', 7002, 'Map quiz (makeup)', *hist, Time.utc(2027, 2, 9, 18, 0)),
  item('sub_assignment', 9101, 'Week 3 discussion Reply to Topic', *hist, Time.utc(2027, 1, 30, 4, 59), all_day: Date.new(2027, 1, 29), parent: 7003),
  item('sub_assignment', 9102, 'Week 3 discussion Required Replies (2)', *hist, Time.utc(2027, 2, 1, 4, 59), all_day: Date.new(2027, 1, 31), parent: 7003),
  item('calendar_event', 301, 'MATH 221 lecture', *math, Time.utc(2027, 1, 20, 16, 0), ends: Time.utc(2027, 1, 20, 16, 50), place: 'Science Hall, Room 204'),
  item('calendar_event', 302, 'No class', *hist, Time.utc(2027, 3, 15, 6, 0), all_day: Date.new(2027, 3, 15)),
  item('calendar_event', 303, 'My own reminder', nil, 1, Time.utc(2027, 1, 21, 16, 0)),
].each { |e| cal.add_event(e) }
print cal.to_ical
